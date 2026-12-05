import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;

import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.HostAccess;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.graalvm.polyglot.proxy.ProxyArray;
import org.graalvm.polyglot.proxy.ProxyExecutable;
import org.graalvm.polyglot.proxy.ProxyObject;

/**
 * Minimal Java host for the repository's runtime-neutral JavaScript scripts.
 *
 * Guest JavaScript receives load(), print(), arguments, and a narrow host
 * object for timing, binary file access, serial output, and non-blocking input.
 */
public final class GraalJsRunner {
    private GraalJsRunner() {
    }

    public static void main(String[] commandLine) {
        try (Context context = createContext()) {
            installBindings(context, commandLine);
            if (commandLine.length == 0) {
                runInteractive(context);
            } else {
                evaluateFile(context, Path.of(commandLine[0]));
            }
        } catch (Exception error) {
            System.err.println("ERROR: " + error.getMessage());
            error.printStackTrace(System.err);
            System.exit(1);
        }
    }

    private static Context createContext() {
        HostAccess restrictedHostAccess = HostAccess.newBuilder(HostAccess.NONE)
            .allowArrayAccess(true)
            .build();

        return Context.newBuilder("js")
            .allowHostAccess(restrictedHostAccess)
            .allowHostClassLookup(className -> false)
            .allowIO(false)
            .build();
    }

    private static void installBindings(Context context, String[] commandLine) {
        Value bindings = context.getBindings("js");
        String[] scriptArguments = new String[Math.max(0, commandLine.length - 1)];
        if (scriptArguments.length > 0) {
            System.arraycopy(commandLine, 1, scriptArguments, 0, scriptArguments.length);
        }

        bindings.putMember("arguments", ProxyArray.fromArray((Object[]) scriptArguments));
        bindings.putMember("print", (ProxyExecutable) values -> {
            StringBuilder line = new StringBuilder();
            for (int index = 0; index < values.length; index++) {
                if (index > 0) line.append(' ');
                Value value = values[index];
                if (value.isNull()) line.append("null");
                else if (value.isString()) line.append(value.asString());
                else line.append(value.toString());
            }
            System.out.println(line);
            return null;
        });
        bindings.putMember("load", (ProxyExecutable) values -> {
            if (values.length != 1) {
                throw new IllegalArgumentException("load() expects exactly one script path");
            }
            try {
                evaluateFile(context, Path.of(values[0].asString()));
            } catch (IOException error) {
                throw new RuntimeException("Failed to load script", error);
            }
            return null;
        });

        ConcurrentLinkedQueue<Integer> inputQueue = new ConcurrentLinkedQueue<>();
        if (commandLine.length > 0) {
            Thread inputReader = new Thread(() -> {
                try {
                    int character;
                    while ((character = System.in.read()) >= 0) {
                        inputQueue.add(character);
                    }
                } catch (IOException error) {
                    System.err.println("WARN: host input reader stopped: " + error.getMessage());
                }
            }, "graaljs-host-input");
            inputReader.setDaemon(true);
            inputReader.start();
        }

        Map<String, Object> hostMembers = new LinkedHashMap<>();
        hostMembers.put("nanoTime", (ProxyExecutable) values ->
            (double) System.nanoTime());
        hostMembers.put("absolutePath", (ProxyExecutable) values -> {
            requireOneArgument(values, "absolutePath");
            return Path.of(values[0].asString()).toAbsolutePath().normalize().toString();
        });
        hostMembers.put("readBinary", (ProxyExecutable) values -> {
            requireOneArgument(values, "readBinary");
            Path path = Path.of(values[0].asString()).toAbsolutePath().normalize();
            if (!Files.isRegularFile(path)) {
                throw new IllegalArgumentException("File not found: " + path);
            }
            try {
                byte[] bytes = Files.readAllBytes(path);
                if (bytes.length == 0) {
                    throw new IllegalArgumentException("File is empty: " + path);
                }
                return bytes;
            } catch (IOException error) {
                throw new RuntimeException("Failed to read binary file: " + path, error);
            }
        });
        hostMembers.put("writeSerial", (ProxyExecutable) values -> {
            requireOneArgument(values, "writeSerial");
            String serialCharacter = values[0].asString();
            if (serialCharacter.length() != 1) {
                throw new IllegalArgumentException("writeSerial expects one UART byte");
            }
            System.out.write(serialCharacter.charAt(0) & 0xff);
            System.out.flush();
            return null;
        });
        hostMembers.put("readInput", (ProxyExecutable) values -> {
            StringBuilder pending = new StringBuilder();
            Integer character;
            while ((character = inputQueue.poll()) != null) {
                pending.append((char) character.intValue());
            }
            return pending.toString();
        });
        bindings.putMember("host", ProxyObject.fromMap(hostMembers));
    }

    private static void requireOneArgument(Value[] values, String methodName) {
        if (values.length != 1) {
            throw new IllegalArgumentException(methodName + "() expects exactly one argument");
        }
    }

    private static void evaluateFile(Context context, Path scriptPath) throws IOException {
        Path absolutePath = scriptPath.toAbsolutePath().normalize();
        if (!Files.isRegularFile(absolutePath)) {
            throw new IllegalArgumentException("Script not found: " + absolutePath);
        }
        Source source = Source.newBuilder("js", absolutePath.toFile())
            .name(absolutePath.toString())
            .build();
        context.eval(source);
    }

    private static void runInteractive(Context context) throws IOException {
        InputStreamReader reader = new InputStreamReader(System.in);
        System.out.println("GraalJS interactive shell. Enter JavaScript expressions; Ctrl+D to exit.");
        StringBuilder line = new StringBuilder();
        int character;
        while ((character = reader.read()) >= 0) {
            if (character == '\n') {
                if (line.length() == 0) continue;
                try {
                    Value result = context.eval("js", line.toString());
                    if (result != null && !result.isNull() && !result.isHostObject()) {
                        System.out.println(result);
                    }
                } catch (Exception error) {
                    System.err.println(error);
                }
                line.setLength(0);
            } else {
                line.append((char) character);
            }
        }
    }
}

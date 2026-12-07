/*
 * Real RV64 Linux Image + initramfs boot test.
 *
 * Requires locally generated artifacts:
 *   dist/opensbi/fw_jump-base64.js
 *   dist/rv64-linux/images-base64.js
 *
 * Unlike rv64-linux-opensbi-integration-smoke.js, this test boots the actual
 * Linux Image and BusyBox initramfs. It runs until the BusyBox shell prompt
 * appears or the VM halts/errors. Press Ctrl-C to stop a stalled guest.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");
load("src/rv64-fdt.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-elf.js");
load("src/rv64-linux-machine.js");
load("src/rv64-linux-image.js");
load("src/rv64-opensbi.js");

function requireBase64(value, label) {
    if (typeof value !== "string" || !value.length || (value.length & 3) !== 0) {
        throw new Error("Missing or invalid " + label + " Base64 data");
    }
}
function decodeBase64(input, label) {
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var output = [], i, a, b, c, d, n;
    requireBase64(input, label);
    for (i = 0; i < input.length; i += 4) {
        a = alphabet.indexOf(input.charAt(i));
        b = alphabet.indexOf(input.charAt(i + 1));
        c = input.charAt(i + 2) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 2));
        d = input.charAt(i + 3) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 3));
        if (a < 0 || b < 0 || c < 0 || d < 0) {
            throw new Error("Invalid " + label + " Base64 data at offset " + i);
        }
        n = (a << 18) | (b << 12) | (c << 6) | d;
        output.push((n >>> 16) & 255);
        if (input.charAt(i + 2) !== "=") output.push((n >>> 8) & 255);
        if (input.charAt(i + 3) !== "=") output.push(n & 255);
    }
    return output;
}
function dumpStall(machine, repeatedPcSteps) {
    var vm = machine.vm;
    var pc = vm.pc;
    var pcText = RV64Word.toHex(pc);
    var half = null, nextHalf = null, raw = null, length = null, fetchError = null;
    try {
        // vm.pc is a virtual address after Linux enables Sv39. Fetch through
        // the guest translation path rather than reading physical RAM directly.
        half = vm._loadVirtual16(pc);
        length = (half & 3) === 3 ? 4 : 2;
        raw = half;
        if (length === 4) {
            nextHalf = vm._loadVirtual16(RV64Word.add(pc, RV64Word.fromUnsigned32(2)));
            raw = (half | (nextHalf << 16)) >>> 0;
        }
    } catch (error) {
        fetchError = String(error && error.message || error);
    }
    print("===== STALL DIAGNOSTIC =====");
    print("repeatedPcSteps=" + repeatedPcSteps + " pc=" + pcText +
        (fetchError ? " instructionFetchError=" + fetchError :
            " instructionLength=" + length + " rawInstruction=0x" + (raw >>> 0).toString(16)));
    print("privilege=" + vm.privilege + " steps=" + vm.steps + " trapCount=" + vm.trapCount);
    if (vm.lastTrap) {
        print("lastTrap cause=" + vm.lastTrap.cause +
            " interrupt=" + vm.lastTrap.interrupt +
            " value=" + RV64Word.toHex(vm.lastTrap.value) +
            " delegated=" + vm.lastTrap.delegated +
            " from=" + vm.lastTrap.from + " to=" + vm.lastTrap.to);
    } else {
        print("lastTrap=null");
    }
    var csrNumbers = [0x100, 0x105, 0x141, 0x142, 0x143, 0x180,
        0x300, 0x302, 0x303, 0x304, 0x305, 0x341, 0x342, 0x343, 0x344];
    var i, n;
    for (i = 0; i < csrNumbers.length; i++) {
        n = csrNumbers[i];
        print("CSR 0x" + n.toString(16) + "=" + RV64Word.toHex(vm.readCSR(n)));
    }
    for (i = 0; i < 32; i++) {
        print("x" + i + "=" + RV64Word.toHex(vm.regs[i]));
    }
    print("===== END STALL DIAGNOSTIC =====");
}
function diagnostic(machine, label) {
    var vm = machine.vm;
    print(label +
        " steps=" + vm.steps +
        " privilege=" + vm.privilege +
        " pc=" + RV64Word.toHex(vm.pc) +
        " traps=" + vm.trapCount);
}

load("dist/opensbi/fw_jump-base64.js");
load("dist/rv64-linux/images-base64.js");
requireBase64(RV64OpenSBIBase64, "OpenSBI");
requireBase64(RV64LinuxKernelBase64, "Linux kernel");
requireBase64(RV64LinuxInitrdBase64, "Linux initramfs");

print("Decoding OpenSBI firmware...");
var firmwareBytes = decodeBase64(RV64OpenSBIBase64, "OpenSBI");
print("Decoding Linux kernel Image...");
var kernelBytes = decodeBase64(RV64LinuxKernelBase64, "Linux kernel");
print("Decoding Linux initramfs...");
var initrdBytes = decodeBase64(RV64LinuxInitrdBase64, "Linux initramfs");
print("Decoded bytes: firmware=" + firmwareBytes.length +
    " kernel=" + kernelBytes.length + " initramfs=" + initrdBytes.length);

var W = RV64Word;
var machine = RV64LinuxMachine.create({
    ramBase: W.fromUnsigned32(0x80000000),
    ramSize: 128 * 1024 * 1024,
    hartId: 0
});
print("Preparing Linux Image, initramfs, and DTB...");
var bootInfo = RV64LinuxImage.prepare(machine, kernelBytes, initrdBytes, {
    bootargs: "console=ttyS0 earlycon=sbi rdinit=/init",
    isa: "rv64imac_zicsr_zifencei"
});
print("Kernel entry=" + W.toHex(bootInfo.kernelEntry) +
    " initrd=[" + W.toHex(bootInfo.initrdStart) +
    ", " + W.toHex(bootInfo.initrdEnd) +
    ") DTB=" + W.toHex(bootInfo.dtbAddress));

print("Loading and starting upstream OpenSBI...");
var boot = RV64OpenSBI.launchLinux(machine, firmwareBytes, bootInfo);
if (boot.handoff.privilege !== 3) {
    throw new Error("OpenSBI did not start in M-mode");
}
diagnostic(machine, "OpenSBI entry");

var vm = machine.vm;
var previousOutputLength = 0;
var nextReport = 1000000;
var linuxVersionSeen = false;
var initramfsSeen = false;
var shellStarted = false;
var shellPromptSeen = false;
var pcVisits = {};
var samePcSteps = 0;
var STALL_THRESHOLD = 250000;

print("Running guest with a repeated-PC detector (250,000 consecutive steps).");
while (!vm.halted && !shellPromptSeen) {
    vm.step();

    if (vm.output.indexOf("Linux version ") >= 0) linuxVersionSeen = true;
    if (vm.output.indexOf("RV64 initramfs is running.") >= 0) initramfsSeen = true;
    if (vm.output.indexOf("Starting BusyBox shell...") >= 0) shellStarted = true;
    if (shellStarted && /# $/.test(vm.output)) shellPromptSeen = true;

    var currentPc = W.toHex(vm.pc);
    pcVisits[currentPc] = (pcVisits[currentPc] || 0) + 1;
    samePcSteps = pcVisits[currentPc];
    if (samePcSteps >= STALL_THRESHOLD) {
        var newOutput = vm.output.substring(previousOutputLength);
        if (newOutput.length) {
            print("----- guest UART -----");
            print(newOutput);
            previousOutputLength = vm.output.length;
        }
        dumpStall(machine, samePcSteps);
        throw new Error("Repeated PC detected; guest stopped for diagnosis");
    }

    if (vm.steps >= nextReport) {
        var progressOutput = vm.output.substring(previousOutputLength);
        if (progressOutput.length) {
            print("----- guest UART -----");
            print(progressOutput);
            previousOutputLength = vm.output.length;
        }
        diagnostic(machine, "Progress");
        nextReport += 1000000;
    }
}
var remainingOutput = vm.output.substring(previousOutputLength);
if (remainingOutput.length) {
    print("----- guest UART -----");
    print(remainingOutput);
}
diagnostic(machine, "Guest stopped");

if (shellPromptSeen) {
    print("PASS: real Linux kernel booted and BusyBox shell prompt appeared");
} else {
    print("Linux version seen: " + linuxVersionSeen);
    print("initramfs started: " + initramfsSeen);
    print("BusyBox shell started: " + shellStarted);
    if (vm.halted) throw new Error("Guest halted before reaching the BusyBox shell");
    throw new Error("Guest loop ended before reaching the BusyBox shell");
}

/*
 * Adapter from the shared VM configuration model to the existing RV32
 * Linux machine assembly.
 *
 * This is intentionally limited to capabilities already implemented by the
 * RV32 machine. It does not emulate storage, GPU, sound, networking, UEFI,
 * multiple harts, or a real OpenSBI firmware binary.
 *
 * Load after vm-config.js and all RV32 Linux machine modules.
 */
(function (root) {
    "use strict";

    var SUPPORTED_EXTENSIONS = {
        i: true,
        m: true,
        a: true,
        zicsr: true,
        zifencei: true
    };

    function fail(message) {
        throw new Error("RV32 VM adapter: " + message);
    }

    function cloneOptions(options) {
        var result = {}, key;
        if (options === undefined || options === null) return result;
        if (typeof options !== "object" ||
                Object.prototype.toString.call(options) === "[object Array]") {
            fail("hostOptions must be an object");
        }
        for (key in options) {
            if (Object.prototype.hasOwnProperty.call(options, key)) {
                result[key] = options[key];
            }
        }
        return result;
    }

    function validateConfiguration(config) {
        var i, extension;
        if (config.architecture !== "rv32") {
            fail("only architecture rv32 can be instantiated by this adapter");
        }
        if (config.cpu.model !== "generic-rv32") {
            fail("only CPU model generic-rv32 is implemented");
        }
        if (config.cpu.cores !== 1) {
            fail("the current RV32 machine supports exactly one hart");
        }
        for (i = 0; i < config.cpu.extensions.length; i++) {
            extension = config.cpu.extensions[i];
            if (!SUPPORTED_EXTENSIONS[extension]) {
                fail("CPU extension " + extension + " is not implemented by the RV32 machine");
            }
        }
        if (config.firmware.mode !== "opensbi") {
            fail("UEFI firmware is not implemented");
        }
        if (config.storage.length !== 0) {
            fail("storage devices are not implemented yet");
        }
        if (config.display.adapter !== "none") {
            fail("display adapters are not implemented yet");
        }
        if (config.audio.enabled || config.audio.adapter !== "none") {
            fail("audio devices are not implemented yet");
        }
        if (config.network.adapter !== "none") {
            fail("network devices are not implemented yet");
        }
        if (!root.RV32LinuxMachine || typeof root.RV32LinuxMachine.create !== "function") {
            fail("load the RV32 Linux machine modules before this adapter");
        }
    }

    function createLinuxMachine(input, hostOptions) {
        if (!root.RVVMConfig || typeof root.RVVMConfig.normalize !== "function") {
            fail("load src/vm-config.js before this adapter");
        }

        var config = root.RVVMConfig.normalize(input);
        validateConfiguration(config);

        var options = cloneOptions(hostOptions);
        options.ramSize = config.memory.sizeMiB * 1024 * 1024;

        var machine = root.RV32LinuxMachine.create(options);
        machine.configuration = config;
        machine.architecture = "rv32";
        machine.firmwareMode = "opensbi";
        machine.firmwareImplementation = "existing-rv32-sbi-shim";
        return machine;
    }

    root.RV32VMAdapter = {
        createLinuxMachine: createLinuxMachine
    };
}(this));

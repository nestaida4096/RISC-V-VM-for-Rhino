/*
 * Shared virtual-machine configuration model.
 *
 * Pure ES5 JavaScript. This module validates configuration only; it does not
 * claim that every selected CPU or device backend is implemented yet.
 */
(function (root) {
    "use strict";

    var ARCHITECTURES = { rv32: true, riscv64: true };
    var STORAGE_TYPES = { disk: true, cdrom: true };

    function clone(value) {
        var result, key, i;
        if (value === null || typeof value !== "object") return value;
        if (Object.prototype.toString.call(value) === "[object Array]") {
            result = [];
            for (i = 0; i < value.length; i++) result.push(clone(value[i]));
            return result;
        }
        result = {};
        for (key in value) {
            if (Object.prototype.hasOwnProperty.call(value, key)) {
                result[key] = clone(value[key]);
            }
        }
        return result;
    }

    function fail(message) {
        throw new Error("VM configuration: " + message);
    }

    function requireObject(value, name) {
        if (!value || typeof value !== "object" ||
                Object.prototype.toString.call(value) === "[object Array]") {
            fail(name + " must be an object");
        }
        return value;
    }

    function positiveInteger(value, name, min, max) {
        if (typeof value !== "number" || value !== Math.floor(value) ||
                value < min || value > max) {
            fail(name + " must be an integer between " + min + " and " + max);
        }
        return value;
    }

    function normalize(input) {
        var source = input === undefined || input === null ? {} : clone(input);
        var cpu, memory, firmware, storage, display, audio, network;
        var i, item, seenBootable = false, seenBootOrder = {};

        requireObject(source, "root");

        source.name = source.name === undefined ? "New virtual machine" : String(source.name);
        if (!source.name.replace(/^\\s+|\\s+$/g, "")) fail("name must not be empty");

        source.architecture = source.architecture || "rv32";
        if (!ARCHITECTURES[source.architecture]) {
            fail("architecture must be rv32 or riscv64");
        }

        source.machine = source.machine || "virt";
        if (source.machine !== "virt") fail("only the virt machine profile is currently defined");

        cpu = source.cpu === undefined ? {} : requireObject(source.cpu, "cpu");
        cpu.model = cpu.model || (source.architecture === "rv32" ? "generic-rv32" : "generic-rv64");
        cpu.cores = cpu.cores === undefined ? 1 : positiveInteger(cpu.cores, "cpu.cores", 1, 256);
        cpu.extensions = cpu.extensions || ["i", "m", "a", "zicsr", "zifencei"];
        if (Object.prototype.toString.call(cpu.extensions) !== "[object Array]") {
            fail("cpu.extensions must be an array");
        }
        for (i = 0; i < cpu.extensions.length; i++) {
            if (typeof cpu.extensions[i] !== "string" ||
                    !/^[a-z][a-z0-9]*$/.test(cpu.extensions[i])) {
                fail("cpu.extensions contains an invalid extension name");
            }
        }
        source.cpu = cpu;

        memory = source.memory === undefined ? {} : requireObject(source.memory, "memory");
        memory.sizeMiB = memory.sizeMiB === undefined ? 128 :
            positiveInteger(memory.sizeMiB, "memory.sizeMiB", 16, 1048576);
        source.memory = memory;

        firmware = source.firmware === undefined ? {} : requireObject(source.firmware, "firmware");
        firmware.mode = firmware.mode || "opensbi";
        if (firmware.mode !== "opensbi" && firmware.mode !== "uefi") {
            fail("firmware.mode must be opensbi or uefi");
        }
        if (firmware.mode === "uefi") {
            firmware.code = firmware.code || "";
            firmware.variables = firmware.variables || "";
            if (typeof firmware.code !== "string" || !firmware.code) {
                fail("UEFI firmware.code is required and must be a path string");
            }
            if (typeof firmware.variables !== "string") {
                fail("UEFI firmware.variables must be a path string");
            }
        }
        source.firmware = firmware;

        storage = source.storage === undefined ? [] : source.storage;
        if (Object.prototype.toString.call(storage) !== "[object Array]") {
            fail("storage must be an array");
        }
        storage = clone(storage);
        for (i = 0; i < storage.length; i++) {
            item = requireObject(storage[i], "storage[" + i + "]");
            if (!STORAGE_TYPES[item.type]) {
                fail("storage[" + i + "].type must be disk or cdrom");
            }
            if (typeof item.path !== "string" || !item.path) {
                fail("storage[" + i + "].path is required");
            }
            item.readOnly = item.type === "cdrom" ? true : !!item.readOnly;
            if (item.bootable) {
                if (seenBootable) fail("only one storage device may be marked bootable");
                seenBootable = true;
            }
        }
        source.storage = storage;

        display = source.display === undefined ? {} : requireObject(source.display, "display");
        display.adapter = display.adapter || "none";
        if (display.adapter !== "none" && display.adapter !== "virtio-gpu") {
            fail("display.adapter must be none or virtio-gpu");
        }
        display.width = display.width === undefined ? 1280 :
            positiveInteger(display.width, "display.width", 320, 16384);
        display.height = display.height === undefined ? 720 :
            positiveInteger(display.height, "display.height", 200, 16384);
        source.display = display;

        audio = source.audio === undefined ? {} : requireObject(source.audio, "audio");
        audio.adapter = audio.adapter || "none";
        if (audio.adapter !== "none" && audio.adapter !== "virtio-snd") {
            fail("audio.adapter must be none or virtio-snd");
        }
        audio.enabled = audio.enabled === undefined ? audio.adapter !== "none" : !!audio.enabled;
        source.audio = audio;

        network = source.network === undefined ? {} : requireObject(source.network, "network");
        network.adapter = network.adapter || "none";
        if (network.adapter !== "none" && network.adapter !== "virtio-net") {
            fail("network.adapter must be none or virtio-net");
        }
        source.network = network;

        source.bootOrder = source.bootOrder === undefined ? ["cdrom", "disk"] : source.bootOrder;
        if (Object.prototype.toString.call(source.bootOrder) !== "[object Array]") {
            fail("bootOrder must be an array");
        }
        source.bootOrder = source.bootOrder.slice(0);
        for (i = 0; i < source.bootOrder.length; i++) {
            if (source.bootOrder[i] !== "cdrom" && source.bootOrder[i] !== "disk" &&
                    source.bootOrder[i] !== "network") {
                fail("bootOrder entries must be cdrom, disk, or network");
            }
            if (seenBootOrder[source.bootOrder[i]]) {
                fail("bootOrder entries must not contain duplicates");
            }
            seenBootOrder[source.bootOrder[i]] = true;
        }

        return source;
    }

    root.RVVMConfig = { normalize: normalize };
}(this));

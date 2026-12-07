/*
 * RISC-V Linux flat Image loader tests.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");
load("src/rv64-elf.js");
load("src/rv64-fdt.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-linux-machine.js");
load("src/rv64-linux-image.js");

var W = RV64Word;
function eq(a, b, label) {
    if (a !== b) throw new Error("FAIL " + label + ": expected " + b + ", got " + a);
}
function throws(fn, label) {
    var failed = false;
    try { fn(); } catch (e) { failed = true; }
    eq(failed, true, label);
}
function put32(a, o, v) {
    a[o] = v & 255;
    a[o + 1] = (v >>> 8) & 255;
    a[o + 2] = (v >>> 16) & 255;
    a[o + 3] = (v >>> 24) & 255;
}
function put64(a, o, v) {
    put32(a, o, v.lo);
    put32(a, o + 4, v.hi);
}
function makeImage(imageSize, flags) {
    var a = [], i;
    for (i = 0; i < 256; i++) a.push(0);
    /* The first two words are executable header instructions. */
    put32(a, 0, 0x00000013);
    put32(a, 4, 0x00000013);
    put64(a, 8, W.fromUnsigned32(0x200000));
    put64(a, 16, W.fromUnsigned32(imageSize));
    put64(a, 24, W.fromUnsigned32(flags || 0));
    put32(a, 32, 2); /* Header version 0.2 */
    put64(a, 40, W.fromUnsigned32(0));
    put32(a, 0x30, 0x43534952); /* Deprecated "RISC" prefix */
    put32(a, 0x34, 0x00000056);
    put32(a, 0x38, 0x05435352); /* "RSC\\x05" */
    return a;
}
function makeMachine() {
    return RV64LinuxMachine.create({
        ramBase: W.fromUnsigned32(0x80000000),
        ramSize: 64 * 1024 * 1024
    });
}
function byteAt(vm, address, offset) {
    return vm.load8(W.add(address, W.fromUnsigned32(offset)));
}

var machine = makeMachine();
var image = makeImage(0x400000, 0);
var initrd = [0x49, 0x4e, 0x49, 0x54, 0x52, 0x44];
/* Poison the memory-only tail to prove the loader clears Linux BSS. */
machine.vm.store8(W.add(W.fromUnsigned32(0x80200000),
    W.fromUnsigned32(image.length)), 0x5a);
machine.vm.store8(W.fromUnsigned32(0x805fffff), 0xa5);
var prepared = RV64LinuxImage.prepare(machine, image, initrd, {
    bootargs: "console=ttyS0 earlycon=sbi rdinit=/init"
});
var expectedEntry = W.fromUnsigned32(0x80200000);
eq(prepared.kernelFormat, "riscv-linux-image", "flat Image format identified");
eq(W.toHex(prepared.kernelEntry), W.toHex(expectedEntry),
    "2 MiB Image text_offset determines kernel entry");
eq(W.toHex(prepared.kernelImageSize), W.toHex(W.fromUnsigned32(0x400000)),
    "header image_size is reserved");
eq(prepared.segments.length, 1, "one reserved kernel image range");
eq(prepared.segments[0].fileSize, image.length, "file bytes copied");
eq(W.toHex(prepared.segments[0].memorySize), W.toHex(W.fromUnsigned32(0x400000)),
    "effective image range reserved");
eq(byteAt(machine.vm, prepared.kernelEntry, 0), 0x13,
    "kernel image copied to physical load address");
eq(byteAt(machine.vm, prepared.kernelEntry, 255), image[255],
    "kernel image final byte copied");
eq(byteAt(machine.vm, prepared.kernelEntry, image.length), 0,
    "memory-only kernel BSS begins zeroed");
eq(byteAt(machine.vm, prepared.kernelEntry, 0x3fffff), 0,
    "last byte of image_size range is zeroed");
eq(byteAt(machine.vm, prepared.initrdStart, 0), 0x49,
    "initrd copied");
eq(prepared.firmwareHandoffRequired, true,
    "OpenSBI handoff remains required");
eq(prepared.privilegeAtReturn, 3,
    "image preparation does not fake privilege transition");

var dtb = [];
for (var i = 0; i < prepared.dtbSize; i++) {
    dtb.push(byteAt(machine.vm, prepared.dtbAddress, i));
}
function readBe32(bytes, offset) {
    return (((bytes[offset] & 255) << 24) |
        ((bytes[offset + 1] & 255) << 16) |
        ((bytes[offset + 2] & 255) << 8) |
        (bytes[offset + 3] & 255)) >>> 0;
}
var reserveMapOffset = readBe32(dtb, 16);
var structureOffset = readBe32(dtb, 8);
eq(structureOffset, reserveMapOffset + 16,
    "DTB structure begins after one complete 16-byte reserve-map terminator");
for (var reserveByte = 0; reserveByte < 16; reserveByte++) {
    eq(dtb[reserveMapOffset + reserveByte], 0,
        "DTB reserve-map terminator byte " + reserveByte + " is zero");
}
function hasAscii(bytes, value) {
    for (var p = 0; p <= bytes.length - value.length; p++) {
        var match = true;
        for (var q = 0; q < value.length; q++) {
            if (bytes[p + q] !== value.charCodeAt(q)) {
                match = false;
                break;
            }
        }
        if (match) return true;
    }
    return false;
}
eq(hasAscii(dtb, "rdinit=/init"), true, "DTB contains Linux bootargs");
eq(hasAscii(dtb, "linux,initrd-start"), true, "DTB advertises initrd");

var invalidMachine = makeMachine();
var kernelAddress = W.fromUnsigned32(0x80200000);
invalidMachine.vm.store8(kernelAddress, 0x5a);
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, makeImage(0x400000, 1), [], {});
}, "big-endian Image rejected");
eq(invalidMachine.vm.load8(kernelAddress), 0x5a,
    "invalid Image leaves RAM unchanged");
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, makeImage(0xff, 0), [], {});
}, "image_size smaller than file rejected");
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, makeImage(0x4000000, 0), [], {});
}, "kernel image outside RAM rejected");
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, makeImage(0x400000, 0), [1, 2], {
        initrdAddress: W.fromUnsigned32(0x80201000)
    });
}, "initrd/kernel overlap rejected");
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, makeImage(0x400000, 0), [], {
        dtbAddress: W.fromUnsigned32(0x80201000)
    });
}, "DTB/kernel overlap rejected");
var invalidMagic = makeImage(0x400000, 0);
put32(invalidMagic, 0x38, 0);
throws(function () {
    RV64LinuxImage.prepare(invalidMachine, invalidMagic, [], {});
}, "invalid Image magic rejected");

print("PASS: RISC-V Linux Image header validation, 2 MiB load address, initrd/DTB placement, overlap guards, and no-write-on-invalid behavior");

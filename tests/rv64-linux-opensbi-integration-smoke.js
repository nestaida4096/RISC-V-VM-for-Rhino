/*
 * End-to-end integration of the real upstream OpenSBI binary with the
 * RISC-V Linux flat-Image loader. The guest kernel payload is deliberately
 * synthetic: this validates placement, firmware execution, S-mode handoff,
 * and the first kernel instructions, not a real Linux boot.
 *
 * Build dist/opensbi/fw_jump-base64.js with tools/build-opensbi-fw-jump.sh.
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

var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}
function put32(bytes, offset, value) {
    bytes[offset] = value & 255;
    bytes[offset + 1] = (value >>> 8) & 255;
    bytes[offset + 2] = (value >>> 16) & 255;
    bytes[offset + 3] = (value >>> 24) & 255;
}
function put64(bytes, offset, value) {
    put32(bytes, offset, value.lo);
    put32(bytes, offset + 4, value.hi);
}
function makeSyntheticLinuxImage() {
    var bytes = [], i;
    for (i = 0; i < 128; i++) bytes.push(0);
    /* Linux Image entry stub: jump over the 64-byte header. */
    put32(bytes, 0, 0x0400006f); // jal x0, +64
    put32(bytes, 4, 0x00000013); // nop
    put64(bytes, 8, W.fromUnsigned32(0x200000)); // text_offset
    put64(bytes, 16, W.fromUnsigned32(0x200000)); // image_size
    put64(bytes, 24, W.fromUnsigned32(0)); // little-endian flags
    put32(bytes, 32, 2); // header version 0.2
    put64(bytes, 40, W.fromUnsigned32(0));
    put32(bytes, 0x30, 0x43534952); // deprecated RISC prefix
    put32(bytes, 0x34, 0x00000056);
    put32(bytes, 0x38, 0x05435352); // magic2
    /* Tiny S-mode payload writes 'L' to the virt UART. */
    put32(bytes, 64, 0x100002b7); // lui t0, 0x10000
    put32(bytes, 68, 0x04c00313); // addi t1, x0, 'L'
    put32(bytes, 72, 0x00628023); // sb t1, 0(t0)
    return bytes;
}
function decodeBase64(input) {
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var output = [], i, a, b, c, d, n;
    if (!input || (input.length & 3) !== 0) {
        throw new Error("Invalid OpenSBI Base64 wrapper");
    }
    for (i = 0; i < input.length; i += 4) {
        a = alphabet.indexOf(input.charAt(i));
        b = alphabet.indexOf(input.charAt(i + 1));
        c = input.charAt(i + 2) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 2));
        d = input.charAt(i + 3) === "=" ? 0 : alphabet.indexOf(input.charAt(i + 3));
        if (a < 0 || b < 0 || c < 0 || d < 0) {
            throw new Error("Invalid OpenSBI Base64 data at offset " + i);
        }
        n = (a << 18) | (b << 12) | (c << 6) | d;
        output.push((n >>> 16) & 255);
        if (input.charAt(i + 2) !== "=") output.push((n >>> 8) & 255);
        if (input.charAt(i + 3) !== "=") output.push(n & 255);
    }
    return output;
}

load("dist/opensbi/fw_jump-base64.js");
if (typeof RV64OpenSBIBase64 !== "string" || !RV64OpenSBIBase64.length) {
    throw new Error("Missing dist/opensbi/fw_jump-base64.js; build OpenSBI first");
}
var firmwareBytes = decodeBase64(RV64OpenSBIBase64);
var machine = RV64LinuxMachine.create({
    ramBase: W.fromUnsigned32(0x80000000),
    ramSize: 128 * 1024 * 1024,
    hartId: 0
});
var kernelBytes = makeSyntheticLinuxImage();
var initrdBytes = [0x49, 0x4e, 0x49, 0x54];
var bootInfo = RV64LinuxImage.prepare(machine, kernelBytes, initrdBytes, {
    bootargs: "console=ttyS0 earlycon=sbi rdinit=/init",
    isa: "rv64imac_zicsr_zifencei"
});
var kernelEntry = W.fromUnsigned32(0x80200000);
eq(W.toHex(bootInfo.kernelEntry), W.toHex(kernelEntry),
    "Linux Image is placed at OpenSBI FW_JUMP next address");
var boot = RV64OpenSBI.launchLinux(machine, firmwareBytes, bootInfo);
eq(boot.handoff.privilege, 3, "OpenSBI starts in M-mode");
eq(W.toHex(boot.handoff.pc), "0x0000000080000000",
    "OpenSBI FW_JUMP firmware entry");

var maxSteps = 7000000;
var steps = 0;
var handedOff = false;
for (steps = 0; steps < maxSteps; steps++) {
    if (machine.vm.privilege === 1 && W.equal(machine.vm.pc, kernelEntry)) {
        handedOff = true;
        break;
    }
    machine.vm.step();
}
if (!handedOff) {
    throw new Error("OpenSBI did not hand off to the Linux Image entry; steps=" +
        steps + " privilege=" + machine.vm.privilege +
        " pc=" + W.toHex(machine.vm.pc) +
        " UART tail=" + machine.vm.output.substring(
            Math.max(0, machine.vm.output.length - 400)));
}
eq(machine.vm.privilege, 1, "kernel entry runs in S-mode");
/* Execute the header jump, then the three-instruction S-mode payload. */
machine.vm.step();
machine.vm.step();
machine.vm.step();
machine.vm.step();
eq(machine.vm.output.charAt(machine.vm.output.length - 1), "L",
    "S-mode kernel payload writes through the guest UART");
print("PASS: real upstream OpenSBI execution, Linux Image placement, S-mode handoff, and first kernel instructions");

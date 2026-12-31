// ONNX Runtime reserves a 4 GB address range for its shared memory. iPhones refuse that outright
// ("Out of memory"), although a few hundred MB is all that is used. Ask for 1 GB, then less if refused.
// public/tts-worker.js carries the same shim because it is a classic script.
const Native = WebAssembly.Memory;
WebAssembly.Memory = new Proxy(Native, {
  construct(target, [d]) {
    if (!d?.shared || !(d.maximum > 16384)) return new target(d);
    for (const maximum of [16384, 12288, 8192]) { // pages of 64 KiB
      try { return new target({ ...d, maximum }); } catch (e) { if (maximum === 8192) throw e; }
    }
  },
});

// Chromium stores the machine code of engines loaded with the streaming API and maps all of it back in on the next
// visit: 300-900 MB for hardly any gain in speed. Compiling from bytes avoids that. (WebKit keeps no such cache.)
if (navigator.userAgentData) WebAssembly.instantiateStreaming = async (source, imports) => WebAssembly.instantiate(await (await source).arrayBuffer(), imports);

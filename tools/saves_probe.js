// OPFS save folder inventory, evaluated in the page (web/phone.mjs glf step).
(async () => {
  const root = await navigator.storage.getDirectory();
  const out = {};
  const walk = async (h, pre) => {
    for await (const [n, e] of h.entries()) {
      if (e.kind === 'directory') await walk(e, pre + n + '/');
      else out[pre + n] = (await e.getFile()).size;
    }
  };
  try { await walk(await root.getDirectoryHandle('save'), ''); } catch (e) { out.save = 'missing: ' + e.message; }
  return out;
})()

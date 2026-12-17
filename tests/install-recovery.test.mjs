import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=name=>readFile(new URL("../"+name,import.meta.url),"utf8");
const [index,install,recovery]=await Promise.all([read("index.html"),read("work/install.js"),read("work/recovery.js")]);
// The home page install button has no <header> ancestor; the instructions
// fallback must not throw there.
assert.match(index,/id="installApp"/);
assert.doesNotMatch(index,/<header/);
assert.match(install,/\(button\.closest\("header"\) \?\? button\)\.after\(help\)/);
assert.doesNotMatch(install,/button\.closest\("header"\)\.after/);
// Password recovery uses the same locally vendored SDK as the work page.
assert.match(recovery,/import \{ createClient \} from "\.\/supabase-client\.js";/);
assert.doesNotMatch(recovery,/https?:\/\//);
console.log("Home install instructions fallback and local recovery SDK guards passed");

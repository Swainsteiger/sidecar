// Drive the Car Thing's Chromium from the PC through its DevTools port (2222 on the device).
//   node tools/cdp.ts shot [file.png]     screenshot of the Car Thing screen (knob area outlined with --knob)
//   node tools/cdp.ts eval "<js>"         run JS in the page and print the result
//   node tools/cdp.ts nav <url>           navigate the page
//   node tools/cdp.ts keys [seconds]      log key and wheel events (press the Car Thing buttons meanwhile)
//   node tools/cdp.ts tour <dir> [pages]  screenshot several pages over one connection (knob outlined)
// The Car Thing's adbd crashes when sessions come in quick succession, so this tool waits a moment
// first, reuses the port forward if it is there, and does everything over a single connection.
// Uses the adb found by companion/adb.ts. Node 24 has WebSocket built in.

import fs from "node:fs";
import { adbPath, adb, findDevice } from "../companion/adb.ts";

const LOCAL_PORT = 9223;

export async function connect(): Promise<{ send: (method: string, params?: object) => Promise<any>; close: () => void }> {
  await new Promise((r) => setTimeout(r, 2000));
  if (!(await findDevice())) throw new Error("No Car Thing on adb"); // also aims the commands below at it

  const fwd = await adb(["forward", "--list"]); // answered by the PC's adb server, not the device
  if (!fwd.includes(`tcp:${LOCAL_PORT} tcp:2222`)) await adb(["forward", `tcp:${LOCAL_PORT}`, "tcp:2222"]);
  const list = (await (await fetch(`http://127.0.0.1:${LOCAL_PORT}/json`)).json()) as any[];
  const page = list.find((p) => p.type === "page");
  if (!page) throw new Error("No page found on the Car Thing");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const myId = ++id;
      pending.set(myId, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
  return { send, close: () => ws.close() };
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!adbPath()) throw new Error("adb not found");
  const cdp = await connect();
  try {
    if (cmd === "shot") {
      const file = args.find((a) => !a.startsWith("--")) || "shot.png";
      if (args.includes("--knob")) {
        // Outline where the knob sits over the screen, to check nothing important is under it.
        await cdp.send("Runtime.evaluate", {
          expression: `(function(){var d=document.getElementById('__knob')||document.createElement('div');d.id='__knob';d.style.cssText='position:fixed;right:-60px;top:-50px;width:200px;height:360px;border:3px dashed red;border-radius:50%;pointer-events:none;z-index:99999';document.body.appendChild(d);})()`,
        });
      }
      const r = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(file, Buffer.from(r.data, "base64"));
      if (args.includes("--knob")) await cdp.send("Runtime.evaluate", { expression: `var k=document.getElementById('__knob');k&&k.remove()` });
      console.log(file);
    } else if (cmd === "tour") {
      const dir = args[0] || ".";
      const pages = (args[1] || "home,pc,claude,media,network,shortcuts,steam,weather,calendar").split(",");
      const knob = `(function(){var d=document.getElementById('__knob')||document.createElement('div');d.id='__knob';d.style.cssText='position:fixed;right:-60px;top:-50px;width:200px;height:360px;border:3px dashed red;border-radius:50%;pointer-events:none;z-index:99999';document.body.appendChild(d);})()`;
      for (const p of pages) {
        await cdp.send("Runtime.evaluate", { expression: `(function(){var t=document.querySelector('[data-tab=${p}]');t&&t.click();})()` });
        await new Promise((r) => setTimeout(r, 1500));
        await cdp.send("Runtime.evaluate", { expression: knob });
        const r = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(`${dir}/dev-${p}.png`, Buffer.from(r.data, "base64"));
        console.log(`${dir}/dev-${p}.png`);
      }
      await cdp.send("Runtime.evaluate", { expression: `var k=document.getElementById('__knob');k&&k.remove();var h=document.querySelector('[data-tab=home]');h&&h.click()` });
    } else if (cmd === "eval") {
      const r = await cdp.send("Runtime.evaluate", { expression: args.join(" "), returnByValue: true, awaitPromise: true });
      console.log(JSON.stringify(r.result.value ?? r.result.description ?? r, null, 2));
    } else if (cmd === "nav") {
      await cdp.send("Page.navigate", { url: args[0] });
      console.log("navigated");
    } else if (cmd === "keys") {
      const secs = Number(args[0] || 20);
      await cdp.send("Runtime.evaluate", {
        expression: `window.__keys=[];['keydown','keyup'].forEach(function(t){window.addEventListener(t,function(e){window.__keys.push(t+' code='+e.code+' key='+e.key+' keyCode='+e.keyCode)},true)});window.addEventListener('wheel',function(e){window.__keys.push('wheel deltaY='+e.deltaY+' deltaX='+e.deltaX)},true);'ok'`,
      });
      console.log(`Listening for ${secs}s: press each Car Thing button and turn the knob…`);
      await new Promise((r) => setTimeout(r, secs * 1000));
      const r = await cdp.send("Runtime.evaluate", { expression: "window.__keys", returnByValue: true });
      console.log((r.result.value || []).join("\n") || "(nothing)");
    } else {
      console.log("usage: node tools/cdp.ts shot|eval|nav|keys|tour");
    }
  } finally {
    cdp.close();
  }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1].endsWith("cdp.ts")) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}

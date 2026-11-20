import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { NativeS7Server } from "../native.ts";

test("exhausted automatic binds preserve the existing listener and leave the server reusable", async () => {
  const owner = new NativeS7Server();
  const contender = new NativeS7Server();
  const callbacks = { read: () => Buffer.from([42]), write: () => false };
  const require = createRequire(import.meta.url);
  const Client = require("nodes7") as new (options: {
    silent: boolean;
  }) => {
    initiateConnection(
      options: { host: string; port: number; rack: number; slot: number },
      callback: (error?: Error) => void,
    ): void;
    addItems(items: string[]): void;
    readAllItems(callback: (bad: boolean, values: Record<string, unknown>) => void): void;
    dropConnection(callback: () => void): void;
  };
  const client = new Client({ silent: true });
  try {
    owner.start({ host: "127.0.0.1", port: 0 }, callbacks);
    const port = owner.port;
    expect(() => contender.start({ host: "127.0.0.1", port }, callbacks)).toThrow("native error");
    expect(() => contender.start({ host: "192.0.2.1", port: 0 }, callbacks)).toThrow(
      /32 attempts.*native error/,
    );
    await new Promise<void>((resolve, reject) =>
      client.initiateConnection({ host: "127.0.0.1", port, rack: 0, slot: 2 }, (error) =>
        error ? reject(error) : resolve(),
      ),
    );
    client.addItems(["DB1,BYTE0"]);
    const value = await new Promise<unknown>((resolve, reject) =>
      client.readAllItems((bad, values) =>
        bad ? reject(new Error("S7 read failed")) : resolve(values["DB1,BYTE0"]),
      ),
    );
    expect(value).toBe(42);
    contender.start({ host: "127.0.0.1", port: 0 }, callbacks);
    expect(contender.port).toBeGreaterThan(0);
    expect(contender.port).not.toBe(port);
  } finally {
    client.dropConnection(() => {});
    contender.stop();
    owner.stop();
  }
});

test("expired automatic allocation deadline fails without binding and permits retry", () => {
  const server = new NativeS7Server();
  const callbacks = { read: () => undefined, write: () => false };
  try {
    expect(() =>
      server.start({ host: "127.0.0.1", port: 0, deadlineMs: performance.now() - 1 }, callbacks),
    ).toThrow(/deadline reached after 0 attempts/);
    expect(server.port).toBe(0);
    server.start({ host: "127.0.0.1", port: 0 }, callbacks);
    expect(server.port).toBeGreaterThan(0);
  } finally {
    server.stop();
  }
});

async function runNativeScript(body: string): Promise<unknown> {
  const require = createRequire(import.meta.url);
  const script = `
    import { NativeS7Server } from ${JSON.stringify(resolve(import.meta.dir, "../native.ts"))};
    import { createRequire } from "node:module";
    import { openSync, closeSync } from "node:fs";
    const require = createRequire(import.meta.url);
    const Client = require(${JSON.stringify(require.resolve("nodes7"))});
    const client = new Client({silent:true});
    const probe = Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response()});
    const port = probe.port; probe.stop(true);
    const server = new NativeS7Server();
    ${body}`;
  const child = Bun.spawn([process.execPath, "-e", script], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => child.kill(), 3000);
  try {
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    return JSON.parse(stdout.trim());
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) child.kill();
  }
}

test("a write callback can stop its server without deadlock or another transaction", async () => {
  const result = await runNativeScript(`
    let writes = 0;
    server.start({host:"127.0.0.1",port}, {
      read:()=>Buffer.from([0]),
      write:()=>{
        writes++;
        server.stop();
        setTimeout(()=>{
          console.log(JSON.stringify({writes,port:server.port,clients:server.getClientCount()}));
          client.dropConnection(); server.stop(); process.exit(0);
        },30);
        return true;
      }
    });
    client.initiateConnection({host:"127.0.0.1",port,rack:0,slot:2}, error=>{
      if(error) throw error;
      client.writeItems(["DB1,BYTE0","DB2,BYTE0"],[1,2],()=>{});
    });`);
  expect(result).toEqual({ writes: 1, port: 0, clients: 0 });
}, 5000);

// Loading the OPC UA stack can put S7 sockets beyond select's FD_SETSIZE limit.
test.skipIf(process.platform === "win32")(
  "S7 serves sockets above Unix FD_SETSIZE",
  async () => {
    const result = await runNativeScript(`
    const files = Array.from({length:1100},()=>openSync("/dev/null","r"));
    server.start({host:"127.0.0.1",port}, {
      read:()=>Buffer.from([42]), write:()=>true,
    });
    client.initiateConnection({host:"127.0.0.1",port,rack:0,slot:2}, error=>{
      if(error) throw error;
      client.addItems(["DB1,BYTE0"]);
      client.readAllItems((bad,values)=>{
        console.log(JSON.stringify({bad,value:values["DB1,BYTE0"],highDescriptor:Math.max(...files)>1023}));
        client.dropConnection(); server.stop();
        for(const file of files) closeSync(file);
        process.exit(0);
      });
    });`);
    expect(result).toEqual({ bad: false, value: 42, highDescriptor: true });
  },
  5000,
);

test("Node-API rejects undersized responses and closed handles without wedging the server", async () => {
  const result = await runNativeScript(`
    const module = {exports:{}};
    process.dlopen(module, ${JSON.stringify(resolve(import.meta.dir, "../../native/lib/miravo-s7.node"))});
    const native = module.exports;
    const handle = native.create();
    if(native.start(handle,"127.0.0.1",port)!==0) throw new Error("Cannot start native test server");
    let rejected=0, requests=0;
    const request=Buffer.alloc(65556), response=Buffer.alloc(65536,42);
    const timer=setInterval(()=>{
      if(!native.take(handle,request)) return;
      requests++;
      try { native.finish(handle,0,requests===1?Buffer.alloc(1):response); }
      catch(error) { if(!error.message.includes("Request rejected")) throw error; rejected++; }
    },1);
    const read=()=>new Promise(resolve=>client.readAllItems((bad,values)=>resolve({bad,value:values["DB1,BYTE0"]})));
    await new Promise((resolve,reject)=>client.initiateConnection({host:"127.0.0.1",port,rack:0,slot:2},error=>error?reject(error):resolve()));
    client.addItems(["DB1,BYTE0"]);
    const first=await read();
    const second=await read();
    client.dropConnection(); clearInterval(timer); native.destroy(handle);
    let closed=false;
    try { native.take(handle,request); } catch(error) { closed=error.message.includes("closed"); }
    console.log(JSON.stringify({firstBad:first.bad,second,rejected,closed}));
    process.exit(0);
  `);
  expect(result).toEqual({
    firstBad: true,
    second: { bad: false, value: 42 },
    rejected: 1,
    closed: true,
  });
}, 5000);

// A real S7-1500 bounds a read by the negotiated PDU, so 21 DBs fit in one request.
test("a single read of more than 20 items answers every item", async () => {
  const result = await runNativeScript(`
    server.start({host:"127.0.0.1",port}, {
      read:(db)=>Buffer.from([db]), write:()=>true,
    });
    const items = Array.from({length:21},(_,i)=>"DB"+(i+1)+",BYTE0");
    client.initiateConnection({host:"127.0.0.1",port,rack:0,slot:1}, error=>{
      if(error) throw error;
      client.addItems(items);
      client.readAllItems((bad,values)=>{
        console.log(JSON.stringify({bad,values:items.map(item=>values[item])}));
        client.dropConnection(); server.stop(); process.exit(0);
      });
    });`);
  expect(result).toEqual({ bad: false, values: Array.from({ length: 21 }, (_, i) => i + 1) });
}, 5000);

test("a multi-item write larger than the negotiated PDU reaches no write callback", async () => {
  const result = await runNativeScript(`
    let writes = 0;
    server.start({host:"127.0.0.1",port}, {read:()=>Buffer.alloc(1), write:()=>{ writes++; return true; }});
    const frame = (bytes) => Uint8Array.from([3,0,(bytes.length+4)>>8,(bytes.length+4)&255,...bytes]);
    const job = (fn, params, data=[]) => frame([2,0xf0,0x80,0x32,1,0,0,0,fn,
      params.length>>8,params.length&255,data.length>>8,data.length&255,...params,...data]);
    const count = 21, params = [5,count], data = [];
    for (let i = 0; i < count; i++) {
      params.push(0x12,0x0a,0x10,0x02,0,1,0,1,0x84,0,(i*8)>>8,(i*8)&255);
      data.push(0,4,0,8,i, ...(i < count - 1 ? [0] : []));
    }
    const sent = [
      frame([0x11,0xe0,0,0,0,1,0,0xc0,1,0x0a,0xc1,2,1,0,0xc2,2,1,1]),
      job(1,[0xf0,0,0,1,0,1,0,240]),
      job(2,params,data),
    ];
    let step = 0, pdu = 0, answered = false, buffered = new Uint8Array(0);
    const finish = (closed) => {
      console.log(JSON.stringify({pdu, size: sent[2].length - 7, writes, answered, closed}));
      server.stop(); process.exit(0);
    };
    await Bun.connect({hostname:"127.0.0.1", port, socket:{
      open(socket){ socket.write(sent[step++]); },
      data(socket, chunk){
        buffered = Uint8Array.from([...buffered, ...chunk]);
        while (buffered.length >= 4 && buffered.length >= ((buffered[2]<<8)|buffered[3])) {
          const length = (buffered[2]<<8)|buffered[3], packet = buffered.slice(0, length);
          buffered = buffered.slice(length);
          if (step === 2) pdu = (packet[length-2]<<8)|packet[length-1];
          if (step === 3) { answered = true; continue; }
          socket.write(sent[step++]);
          if (step === 3) setTimeout(() => finish(false), 300);
        }
      },
      close(){ if (step === 3) finish(true); },
    }});`);
  expect(result).toMatchObject({ pdu: 240, writes: 0, answered: false });
  expect((result as { size: number }).size).toBeGreaterThan(240);
}, 5000);

import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
const url=process.argv[2],browser=await chromium.launch({headless:true});
try{for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
 const p=await browser.newPage({viewport});const errors=[],requests=[];
 p.on("pageerror",e=>errors.push(String(e)));p.on("request",r=>requests.push(r.url()));p.on("websocket",ws=>errors.push("Unexpected socket "+ws.url()));
 await p.goto(url);await p.getByRole("button",{name:"Start local table"}).waitFor();
 assert.equal(await p.getByRole("button",{name:"Create a private room"}).count(),0);
 assert.equal(await p.getByRole("button",{name:"Play local bots"}).count(),1);
 await p.getByLabel("Players on this device").fill("1");assert.equal(await p.getByRole("button",{name:"Start local table"}).isEnabled(),false);
 await p.getByLabel("Players on this device").fill("2");
 await p.getByLabel("Optional local game seed").fill("pages-local-check");await p.getByRole("button",{name:"Start local table"}).click();
 await p.getByRole("button",{name:"Roll for first turn"}).click();
 await p.getByRole("heading",{name:"Pass the device to Player 2"}).waitFor();
 assert.equal(await p.getByRole("button",{name:"Roll for first turn"}).count(),0);
 await p.getByRole("button",{name:"I'm Player 2"}).click();
 await p.getByRole("button",{name:"Roll for first turn"}).click();
 let rolled=false;
 for(let i=0;i<12;i++){
  await p.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>!b.disabled&&b.getClientRects().length>0&&(/^(I\x27m Player \d+|Roll dice(?:\s*R)?|Roll for first turn(?:\s*R)?)$/.test(b.textContent.trim()))));
  const handoff=p.getByRole("dialog").getByRole("button",{name:/I'm Player/});
  if(await handoff.count()&&await handoff.isVisible()){await handoff.click();continue;}
  const turn=p.getByRole("button",{name:/^Roll dice(?:\s*R)?$/});
  if(await turn.count()&&await turn.isEnabled()){await turn.click();rolled=true;break;}
  const order=p.getByRole("button",{name:"Roll for first turn"});if(await order.count()&&await order.isEnabled()){await order.click();continue;}
  throw Error("No local decision available");
 }
 assert.equal(rolled,true,"Actual local turn must reach a dice roll");
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),true);
 await p.getByRole("button",{name:"Deedline local home"}).click();
 await p.getByRole("button",{name:"Keep playing"}).click();
 await p.getByRole("button",{name:"Deedline local home"}).click();
 await p.getByRole("button",{name:"End local session"}).click();
 await p.getByRole("button",{name:"Play local bots"}).click();
 await p.getByRole("button",{name:"Roll for first turn"}).waitFor();
 await p.getByRole("button",{name:"Roll for first turn"}).click();
 assert.equal(await p.getByRole("heading",{name:/Pass the device to Bot/}).count(),0);
 assert.deepEqual(errors,[]);assert.ok(requests.every(r=>r.startsWith(new URL(url).origin)&&!r.includes("/api/")&&!r.includes("/ws")));
 await p.close();
}}finally{await browser.close();}
console.log("Deedline local original engine: seat validation, order roll, private handoff, bot table, reset and mobile; no remote requests");

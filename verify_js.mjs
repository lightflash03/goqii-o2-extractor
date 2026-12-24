// Validate the NEW web decoders (accumulate-then-split-with-date-guard)
// against a real capture: garbage years must be gone, real dates must remain.
import fs from "fs";
const toHex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
const hexInt = (b,i,n) => parseInt(toHex(b.subarray(i,i+n)),16)||0;
function zigzagV(v){ return (v % 2 === 0) ? v/2 : -((v+1)/2); }
function getVarint(b,i){
  let j=i; while(j<b.length && (b[j]&0x80)!==0) j++;
  if(j>=b.length) return [j,0];
  if(i===j) return [j,zigzagV(b[i])];
  let v=0; for(let k=i;k<=j;k++) v += (b[k]&0x7f)*Math.pow(2,7*(k-i));
  return [j,zigzagV(v)];
}
function markerAt(b,i){ for(let k=0;k<5;k++) if(i+k>=b.length||b[i+k]!==254) return false; return true; }
function splitUnits(blob){ const out=[];let cur=[];let i=0;
  while(i<blob.length){ if(markerAt(blob,i)){ if(cur.length)out.push(new Uint8Array(cur));cur=[];i+=5; }
    else{ cur.push(blob[i]);i++; } } if(cur.length)out.push(new Uint8Array(cur)); return out; }
function dumpDate(y,mo,d){ if(y<1999||y>2100||mo<1||mo>12||d<1||d>31) return null;
  return `${y}-${String(mo).padStart(2,"0")}-${String(d).padStart(2,"0")}`; }

// load real capture -> accumulate per-sub (the FIX)
const blobs={};
for(const l of fs.readFileSync(process.argv[2],"utf8").split("\n")){
  if(!l.includes(" RX ")) continue;
  const b=Buffer.from(l.split(" RX ")[1].split(" ")[0],"hex");
  if(b.length>9 && b[0]===0x55 && b[1]===4){
    const sub=b[2], p=b.subarray(7,b.length-1);
    blobs[sub]= blobs[sub]? Buffer.concat([blobs[sub],p]) : p;
  }
}
console.log("subs seen:", Object.keys(blobs).map(x=>"0x"+x.toString(16)).join(", "));

// STEPS
console.log("\nSTEPS (date-guarded):");
for(const u of splitUnits(blobs[0x82])){
  if(u.length<5) continue;
  const y=2000+u[0],mo=u[1],d=u[2], date=dumpDate(y,mo,d);
  if(!date){ continue; }
  const body=u.subarray(5); let steps=0; const n=Math.floor(body.length/6);
  for(let k=0;k<n;k++) steps+=hexInt(body,k*6,2);
  console.log(`  ${date}  steps=${steps}  (${n} hourly)`);
}
// HR
console.log("\nHR (date-guarded, 30-220 filter):");
for(const u of splitUnits(blobs[0x84])){
  if(u.length<7) continue;
  const y=2000+u[0],mo=u[1],d=u[2], date=dumpDate(y,mo,d);
  if(!date) continue;
  let hr=u[6]; const vals=[hr]; let ds=7;
  while(ds<u.length){ let [j,dv]=getVarint(u,ds); ds=j+1; if(ds>=u.length) break;
    let [k,dh]=getVarint(u,ds); ds=k+1; hr+=dh; vals.push(hr); }
  const v=vals.filter(x=>x>=30&&x<=220);
  if(!v.length) continue;
  console.log(`  ${date}  n=${v.length} min=${Math.min(...v)} max=${Math.max(...v)} avg=${Math.round(v.reduce((a,x)=>a+x,0)/v.length)}`);
}
console.log("\nDONE — garbage-year rows dropped, real dates retained.");
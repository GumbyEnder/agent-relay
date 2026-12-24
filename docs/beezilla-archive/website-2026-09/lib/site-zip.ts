// Standard ZIP32 writer. Store precompressed media without recompressing it.
const encoder=new TextEncoder();
const table=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
function crc32(bytes:Uint8Array){let c=0xffffffff;for(const n of bytes)c=table[(c^n)&255]^(c>>>8);return(c^0xffffffff)>>>0}
export type ZipEntry={name:string;bytes:Uint8Array};
export function makeZip(entries:ZipEntry[]){const chunks:BlobPart[]=[],directory:BlobPart[]=[];let offset=0,directorySize=0;
 for(const entry of entries){const name=encoder.encode(entry.name),crc=crc32(entry.bytes),size=entry.bytes.length;if(offset+size>0xffffffff)throw new Error('Archive exceeds ZIP32 size.');const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x800,true);l.setUint16(12,33,true);l.setUint32(14,crc,true);l.setUint32(18,size,true);l.setUint32(22,size,true);l.setUint16(26,name.length,true);local.set(name,30);chunks.push(local,entry.bytes as Uint8Array<ArrayBuffer>);
 const central=new Uint8Array(46+name.length),c=new DataView(central.buffer);c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x800,true);c.setUint16(14,33,true);c.setUint32(16,crc,true);c.setUint32(20,size,true);c.setUint32(24,size,true);c.setUint16(28,name.length,true);c.setUint32(42,offset,true);central.set(name,46);directory.push(central);directorySize+=central.length;offset+=local.length+size;}
 const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,entries.length,true);v.setUint16(10,entries.length,true);v.setUint32(12,directorySize,true);v.setUint32(16,offset,true);return new Blob([...chunks,...directory,end],{type:'application/zip'});
}

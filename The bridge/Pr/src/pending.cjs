'use strict';
// Heuristic calibrated on the full-frame yellow Premiere 27 Media pending slate.
// Measure the ramp at both edges, require the same field through the centre and
// bright, small rows like the multilingual notice. Colour alone is insufficient.
function pending(data,width,height,channels=4) {
 if(width<40||height<30||data.length!==width*height*channels)return false;
 const at=(x,y)=>(Math.min(height-1,Math.floor(y*height))*width+Math.min(width-1,Math.floor(x*width)))*channels;
 function ramp(i,y){
  const r=data[i],g=data[i+1],b=data[i+2];
  const red=215-111*y;
  return Math.abs(r-red)<21&&Math.abs(r-g-15)<=10&&Math.abs(b-.32*r)<15&&
    (channels!==4||data[i+3]>210);
 }
 let edge=0;
 for(let row=0;row<12;row++){
  const y=(row+.5)/12;
  if(ramp(at(.064,y),y))edge++;
  if(ramp(at(.938,y),y))edge++;
 }
 if(edge<20)return false;
 const nx=Math.min(150,width),ny=Math.min(136,height);
 let base=0,light=0,rows=0;
 for(let row=0;row<ny;row++){
  const y=(row+.5)/ny;
  let ink=0;
  for(let col=0;col<nx;col++){
   const x=(col+.5)/nx,i=at(x,y);
   if(ramp(i,y)){base++;continue;}
   if(x>.20&&x<.80&&y>.13&&y<.86&&data[i]>176&&data[i+1]>165&&data[i+2]>104&&
      (channels!==4||data[i+3]>210)){light++;ink++}
  }
  if(ink>=2)rows++;
 }
 const area=nx*ny;
 return base/area>.76&&light/area>.004&&light/area<.14&&rows>=Math.max(5,ny*.12);
}
module.exports={pending};

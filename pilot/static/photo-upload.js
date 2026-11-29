"use strict";
async function jpegForUpload(file) {
  const url=URL.createObjectURL(file);
  try {
    const image=new Image();
    image.src=url;
    await image.decode();
    const w=image.naturalWidth,h=image.naturalHeight;
    if (Math.min(w,h)<96 || w*h>50000000) throw new Error("invalid_photo");
    const scale=Math.min(1,1600/Math.max(w,h));
    const canvas=document.createElement("canvas");
    canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
    const ctx=canvas.getContext("2d",{alpha:false});
    if (!ctx) throw new Error("invalid_photo");
    ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.84));
    if(!blob?.size) throw new Error("invalid_photo");
    return blob;
  } catch {throw new Error("invalid_photo");}
  finally {URL.revokeObjectURL(url);}
}

async function diagnoseUpload(context,isSame) {
  const data=new FormData();
  data.append("image",await jpegForUpload(context[1]),"leaf.jpg");
  for(let attempt=0;isSame();attempt++){
    try {return await api('/api/photo?'+new URLSearchParams({crop:context[2],part:context[3]}),{method:"POST",body:data});}
    catch(error){
      if(error.status!==503 || attempt>=2)throw error;
      const delay=error.retryAfter ?? 3*2**attempt;
      if(delay>30)throw error;
      if(!isSame())return;
      setStatus("photo-status","modelRetry"," "+(attempt+1)+"/2");
      await new Promise(resolve=>setTimeout(resolve,Math.max(1,delay)*1000));
    }
  }
}

const token=/^[A-Za-z0-9][A-Za-z0-9_.:/@+~#-]{0,255}$/;
export function isReviewModel(value:unknown):value is string {
  if(typeof value!=='string'||value.length>512)return false;
  if(token.test(value))return true;
  try{const t:unknown=JSON.parse(value);return Array.isArray(t)&&t.length===2&&t.every(s=>typeof s==='string'&&token.test(s))&&JSON.stringify(t)===value;}catch{return false;}
}

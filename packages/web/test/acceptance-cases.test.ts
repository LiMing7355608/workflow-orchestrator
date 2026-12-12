import { expect,it } from 'vitest';
import { parseAcceptanceCases } from '../src/components/run/AcceptanceCaseEditor';
const demo={id:1,scenario:'百分比',path:'checks/result.json',field:'result',expected:'220',blocking:true};
it('keeps numeric, text and null expectations typed',()=>{
 expect(parseAcceptanceCases([demo]).cases[0]?.equals).toBe(220);
 expect(parseAcceptanceCases([{...demo,expected:'"220"'}]).cases[0]?.equals).toBe('220');
 expect(parseAcceptanceCases([{...demo,expected:'null',blocking:false}]).cases[0]).toMatchObject({equals:null,blocking:false});
});
it('rejects missing inputs, invalid scope and duplicate JSON field identities',()=>{
 expect(parseAcceptanceCases([{...demo,scenario:''}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...demo,path:'../result.json'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...demo,expected:'{"arbitrary":"object"}'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([demo,{...demo,id:2,path:demo.path.toUpperCase()}]).error).toBeTruthy();
});
it('validates aggregate types and escaped JSON pointers without changing literal keys',()=>{
 const sum={...demo,field:'/cart/amounts',check:'sum' as const};
 expect(parseAcceptanceCases([sum]).cases[0]).toMatchObject({check:'sum',field:'/cart/amounts',equals:220});
 expect(parseAcceptanceCases([{...sum,field:'raw'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...sum,expected:'"220"'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...sum,field:'/cart/~2'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...sum,check:'count',expected:'-1'}]).error).toBeTruthy();
 expect(parseAcceptanceCases([{...demo,field:'/total'}]).cases[0]).not.toHaveProperty('check');
});

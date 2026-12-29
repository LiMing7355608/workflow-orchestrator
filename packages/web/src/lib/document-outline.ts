export interface HeadingBranch { index: number; level: number; parent?: number; children: HeadingBranch[] }
// Use heading order/level, never text-based IDs: repeated titles and skipped levels remain valid.
export function headingBranches(levels: number[]) {
  const roots: HeadingBranch[] = [], stack: HeadingBranch[] = [], flat: HeadingBranch[] = [];
  for (const [index,level] of levels.entries()) {
    while (stack.length && stack[stack.length-1]!.level >= level) stack.pop();
    const parent=stack[stack.length-1], node: HeadingBranch={index,level,parent:parent?.index,children:[]};
    (parent?.children ?? roots).push(node); flat.push(node); stack.push(node);
  }
  return {roots,flat};
}
export function branchPath(flat: HeadingBranch[], index: number) {
  const path:number[]=[]; let node=flat[index];
  while(node){path.unshift(node.index); node=node.parent===undefined?undefined:flat[node.parent];}
  return path;
}

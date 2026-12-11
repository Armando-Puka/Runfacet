const clearance=8;
const markerLength=8;
function prioritize(queue        ,entry      ) {
  let index=queue.length;
  while (index>0) {
    const parent=(index-1)>>1;
    if (queue[parent].cost<=entry.cost) break;
    queue[index]=queue[parent];
    index=parent;
  }
  queue[index]=entry;
}
function cheapest(queue        ) {
  const first=queue[0];
  const tail=queue.pop() ;
  if (!queue.length) return first;
  let index=0;
  while (index*2+1<queue.length) {
    let child=index*2+1;
    if (child+1<queue.length&&queue[child+1].cost<queue[child].cost) child++;
    if (tail.cost<=queue[child].cost) break;
    queue[index]=queue[child];
    index=child;
  }
  queue[index]=tail;
  return first;
}
function ports(box          )        {
  const x=(box.left+box.right)/2;
  const y=(box.top+box.bottom)/2;
  return [0,-14,14].flatMap(offset=>{
    const cx=x+offset,cy=y+offset;
    return [
      {inner:{x:box.left,y:cy},outer:{x:box.left-clearance,y:cy},axis:0,offset},
      {inner:{x:box.right,y:cy},outer:{x:box.right+clearance,y:cy},axis:0,offset},
      {inner:{x:cx,y:box.top},outer:{x:cx,y:box.top-clearance},axis:1,offset},
      {inner:{x:cx,y:box.bottom},outer:{x:cx,y:box.bottom+clearance},axis:1,offset},
    ];
  });
}
function pointIn(box          ,point      ) {
  return point.x>box.left&&point.x<box.right&&point.y>box.top&&point.y<box.bottom;
}
function crosses(box          ,a      ,b      ,axis     ) {
  return axis===0 ? a.y>box.top&&a.y<box.bottom&&Math.max(a.x,b.x)>box.left&&Math.min(a.x,b.x)<box.right :
    a.x>box.left&&a.x<box.right&&Math.max(a.y,b.y)>box.top&&Math.min(a.y,b.y)<box.bottom;
}
function segmentKey(a       ,b       ) {
  return a<b?`${a}:${b}`:`${b}:${a}`;
}
export function routeEdges(nodes           ,links                               ,width       ,height       ) {
  const boxes=nodes.map(({x,y})=>({left:x,top:y,right:x+width,bottom:y+height}));
  const barriers=boxes.map(({left,top,right,bottom})=>({
    left:left-clearance,top:top-clearance,right:right+clearance,bottom:bottom+clearance,
  }));
  const allPorts=boxes.map(ports);
  const coordinates=(axis        )=>{
    const values=allPorts.flatMap(group=>group.map(port=>port.outer[axis]));
    const lanes=values.flatMap(value=>[value-10,value,value+10]);
    return [...new Set(lanes)].sort((a,b)=>a-b);
  };
  const xs=coordinates("x"), ys=coordinates("y");
  const points=ys.flatMap(y=>xs.map(x=>({x,y})));
  const pointIndex=(point      )=>ys.indexOf(point.y)*xs.length+xs.indexOf(point.x);
  const edges            =points.map(()=>[]);
  const blocked=points.map(point=>barriers.some(box=>pointIn(box,point)));
  for (let index=0;index<points.length;index++) {
    if (blocked[index]) continue;
    const connect=(to       ,axis     )=>{
      if (to>=points.length||blocked[to]) return;
      const a=points[index],b=points[to];
      if (barriers.some(box=>crosses(box,a,b,axis))) return;
      const length=Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
      edges[index].push({to,axis,length});
      edges[to].push({to:index,axis,length});
    };
    if (index%xs.length<xs.length-1) connect(index+1,0);
    connect(index+xs.length,1);
  }
  const usedSegments=new Set        ();
  const usedPorts=new Set        ();
  const usedDirections=new Uint8Array(points.length);
  const paths=new Map               ();
  const nodeIndex=new Map(nodes.map((node,index)=>[node.id,index]));
  for (const [from,to] of links) {
    const startNode=nodeIndex.get(from),endNode=nodeIndex.get(to);
    if (startNode===undefined||endNode===undefined) continue;
    const starts=new Map(allPorts[startNode].filter(port=>!blocked[pointIndex(port.outer)])
      .map(port=>[pointIndex(port.outer)*2+port.axis,port]));
    const ends=new Map(allPorts[endNode].filter(port=>!blocked[pointIndex(port.outer)])
      .map(port=>[pointIndex(port.outer)*2+port.axis,port]));
    const distance=new Float64Array(points.length*2).fill(Infinity);
    const parent=new Int32Array(points.length*2).fill(-1);
    const queue        =[];
    for (const [state,port] of starts) {
      const cost=(usedPorts.has(state)?120:0)+Math.abs(port.offset);
      distance[state]=cost;
      prioritize(queue,{state,cost});
    }
    let end=-1;
    let bestEnd=Infinity;
    while (queue.length>0) {
      const {state,cost}=cheapest(queue);
      if (cost!==distance[state]) continue;
      if (cost>=bestEnd) break;
      const port=ends.get(state);
      if (port) {
        const finalCost=cost+(usedPorts.has(state)?120:0)+Math.abs(port.offset);
        if (finalCost<bestEnd) {end=state;bestEnd=finalCost;}
      }
      const point=state>>1, incoming=state%2;
      for (const edge of edges[point]) {
        const next=edge.to*2+edge.axis;
        const bend=edge.axis===incoming?0:24;
        const overlap=usedSegments.has(segmentKey(point,edge.to))?170+edge.length:0;
        const intersection=(usedDirections[edge.to] & (1<<(1-edge.axis)))?42:0;
        const total=cost+edge.length+bend+overlap+intersection;
        if (total>=distance[next]) continue;
        distance[next]=total;
        parent[next]=state;
        prioritize(queue,{state:next,cost:total});
      }
    }
    if (end<0) continue;
    const states         =[];
    for (let state=end;state>=0;state=parent[state]) states.push(state);
    states.reverse();
    usedPorts.add(states[0]);
    usedPorts.add(end);
    const route=states.map(state=>state>>1);
    for (let i=1;i<route.length;i++) {
      usedSegments.add(segmentKey(route[i-1],route[i]));
      const axis=states[i]%2;
      usedDirections[route[i-1]]|=1<<axis;
      usedDirections[route[i]]|=1<<axis;
    }
    const first=starts.get(states[0]) ,last=ends.get(end) ;
    const line=[first.inner,...route.map(index=>points[index]),last.inner];
    const corners=line.filter((point,index)=>{
      if (index===0||index===line.length-1) return true;
      const a=line[index-1],b=line[index+1];
      return !(a.x===point.x&&point.x===b.x)&&!(a.y===point.y&&point.y===b.y);
    });
    paths.set(`${from}:${to}`,corners.map(({x,y},i)=>`${i===0?"M":"L"} ${x} ${y}`).join(" "));
  }
  return paths;
}
export function canPlace(position      ,neighbors           ,width       ,height       ) {
  const gap=markerLength+clearance;
  return neighbors.every(node=>position.x+width+gap<=node.x||node.x+width+gap<=position.x||
    position.y+height+gap<=node.y||node.y+height+gap<=position.y);
}

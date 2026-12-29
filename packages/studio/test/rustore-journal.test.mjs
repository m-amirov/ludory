import test from 'node:test';
import assert from 'node:assert/strict';
import {compileJournalNotes,journalForState,validateJournalNotes} from '../src/rustore-journal.mjs';
const graph={scenes:[{id:'one',beats:[{id:'start',type:'dialogue'},{id:'choose',type:'choice',choices:[{id:'left'},{id:'right'}]},{id:'later',type:'dialogue'},{id:'finish',type:'ending'}]}]};
const note=(id,beatId,optionId)=>({id,triggers:[{beatId,...(optionId?{optionId}:{})}],title:{ru:id+'-ru',en:id+'-en'},text:{ru:'Текст',en:'Text'}});
const data=[note('begin','start'),note('path-left','choose','left'),note('path-right','choose','right'),note('end-of-turn','later')];
const start={type:'next',beatId:'start'},left={type:'choose',beatId:'choose',optionId:'left'},right={type:'choose',beatId:'choose',optionId:'right'},later={type:'next',beatId:'later'};
const ids=(index,state)=>journalForState(index,state,'ru').map(e=>e.id);
test('journal derives from committed actions, not future beat or scene/route state',()=>{
  const idx=compileJournalNotes(graph,data);
  assert.deepEqual(ids(idx,{actionLog:[],sceneId:'one',beatIndex:3,visitedScenes:['one']}),[]);
  assert.deepEqual(ids(idx,{actionLog:[start],beatIndex:1}),['begin']);
  assert.deepEqual(ids(idx,{actionLog:[start,left,later]}),['begin','path-left','end-of-turn']);
  assert.deepEqual(ids(idx,{actionLog:[start,right]}),['begin','path-right']);
});
test('rewind, branch change, restart and existing save require no mutable journal storage',()=>{
  const idx=compileJournalNotes(graph,data);
  const old={actionLog:[start,left,later]};
  const restored=JSON.parse(JSON.stringify(old));
  assert.deepEqual(journalForState(idx,old,'en'),journalForState(idx,restored,'en'));
  assert.equal(journalForState(idx,restored,'en')[0].text,'Text');
  assert.deepEqual(ids(idx,{actionLog:[start]}),['begin']);
  assert.deepEqual(ids(idx,{actionLog:[start,right]}),['begin','path-right']);
  assert.deepEqual(ids(idx,{actionLog:[]}),[]);
});
test('multiple equivalent triggers and repeated actions yield one note in action order',()=>{
  const first=note('one-note','start');first.triggers.push({beatId:'later'});
  const idx=compileJournalNotes(graph,[first,data[1]]);
  assert.deepEqual(ids(idx,{actionLog:[start,start,left,later]}),['one-note','path-left']);
});
test('rejects spoofed, ambiguous, wrong-option, ending and unlocalized journal notes',()=>{
  assert.throws(()=>compileJournalNotes(graph,[note('wrong','unknown')]),/not in authored graph/);
  assert.throws(()=>compileJournalNotes(graph,[note('wrong','choose')]),/not in authored graph/);
  assert.throws(()=>compileJournalNotes(graph,[note('wrong','choose','fake')]),/not in authored graph/);
  assert.throws(()=>compileJournalNotes(graph,[note('wrong','finish')]),/not in authored graph/);
  assert.throws(()=>validateJournalNotes([data[0],{...data[0],id:'duplicate-trigger'}]),/overlapping/);
  assert.throws(()=>validateJournalNotes([{...data[0],title:{ru:'Only Russian'}}]),/Invalid/);
});

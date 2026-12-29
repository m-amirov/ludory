// Journal is a pure projection of committed story actions. It writes no storage,
// changes no graph and never unlocks notes by visit, proximity or route guesses.
const ID=/^[a-z][a-z0-9_-]{0,95}$/;
const cueKey=(beatId,optionId)=>beatId+':'+(optionId??'');
const bilingual=(value,max)=>value&&typeof value==='object'&&Object.keys(value).length===2&&['ru','en'].every(l=>typeof value[l]==='string'&&value[l].trim()===value[l]&&value[l].length>0&&value[l].length<=max);
export function validateJournalNotes(notes) {
  if(!Array.isArray(notes)||notes.length>300)throw new Error('RuStore journal manifest must contain at most 300 notes');
  const ids=new Set(),cues=new Set();
  for(const note of notes){
    if(!note||Object.keys(note).some(k=>!['id','title','text','triggers'].includes(k))||!ID.test(note.id??'')||ids.has(note.id)||
       !bilingual(note.title,80)||!bilingual(note.text,360)||!Array.isArray(note.triggers)||!note.triggers.length||note.triggers.length>12){
      throw new Error('Invalid RuStore journal note');
    }
    ids.add(note.id);
    for(const cue of note.triggers){
      if(!cue||Object.keys(cue).some(k=>!['beatId','optionId'].includes(k))||!ID.test(cue.beatId??'')||
         cue.optionId!==undefined&&!ID.test(cue.optionId)||cues.has(cueKey(cue.beatId,cue.optionId)))throw new Error('Invalid or overlapping RuStore journal trigger');
      cues.add(cueKey(cue.beatId,cue.optionId));
    }
  }
  return notes;
}
export function compileJournalNotes(graph,notes=[]) {
  validateJournalNotes(notes);
  const index=new Map();
  if(!notes.length)return index;
  const beats=new Map(graph.scenes.flatMap(s=>s.beats.map(b=>[b.id,b])));
  for(const note of notes)for(const cue of note.triggers){
    const beat=beats.get(cue.beatId);
    if(!beat||cue.optionId!==undefined&&!(beat.type==='choice'&&beat.choices?.some(c=>c.id===cue.optionId))||
       cue.optionId===undefined&&!['dialogue','echo'].includes(beat.type))throw new Error('RuStore journal trigger not in authored graph: '+cue.beatId);
    index.set(cueKey(cue.beatId,cue.optionId),Object.freeze({id:note.id,title:Object.freeze({...note.title}),text:Object.freeze({...note.text})}));
  }
  return index;
}
export function journalForState(index,state,locale='ru'){
  const seen=new Set(),entries=[];
  const lang=locale==='en'?'en':'ru';
  for(const action of state.actionLog??[]){
    if(!action||!['next','choose'].includes(action.type)||action.type==='choose'&&typeof action.optionId!=='string'||
       action.type==='next'&&action.optionId!==undefined)continue;
    const note=index.get(cueKey(action.beatId,action.optionId));
    if(note&&!seen.has(note.id)){
      seen.add(note.id);entries.push({id:note.id,title:note.title[lang],text:note.text[lang]});
    }
  }
  return entries;
}
const ui={ru:{heading:'Путевые заметки',intro:'Новые записи появляются по мере путешествия и после важных решений.',empty:'Первые заметки появятся после прочитанных событий.'},
  en:{heading:'Travel notes',intro:'New notes appear as the journey unfolds and after important decisions.',empty:'The first notes appear after you have read the story events.'}};
export function renderAndroidJournal(parent,state,locale,index){
  if(!index.size)return false;
  const doc=parent.ownerDocument,strings=ui[locale==='en'?'en':'ru'];
  const section=doc.createElement('section');section.className='rustore-travel-journal';section.dataset.ui='travel-journal';
  const heading=doc.createElement('h3');heading.textContent=strings.heading;section.append(heading);
  const intro=doc.createElement('p');intro.className='rustore-journal-intro';intro.textContent=strings.intro;section.append(intro);
  const entries=journalForState(index,state,locale);
  section.dataset.noteCount=String(entries.length);
  if(!entries.length){
    const empty=doc.createElement('p');empty.className='rustore-journal-empty';empty.textContent=strings.empty;section.append(empty);
  }else{
    const list=doc.createElement('ol');list.className='rustore-journal-list';list.setAttribute('aria-label',strings.heading);
    for(const entry of [...entries].reverse()){
      const item=doc.createElement('li');item.dataset.noteId=entry.id;
      const title=doc.createElement('h4');title.textContent=entry.title;
      const text=doc.createElement('p');text.textContent=entry.text;
      item.append(title,text);list.append(item);
    }
    section.append(list);
  }
  parent.append(section);
  return true; // An explicit empty journal message is itself a valid section.
}

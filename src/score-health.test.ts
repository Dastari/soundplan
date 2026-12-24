import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {it,expect,vi} from 'vitest'
import {SampleBank,sampleZone,type InstrumentMap} from './sample-bank.js'
import {compileSong} from './sequencer.js'

const read=(name:string)=>JSON.parse(readFileSync(name,'utf8'))
const map:InstrumentMap=read('bank/instruments.json')
it('ties every recording to a CC0 source and a measured zone',()=>{
 const files=read('bank/ledger.json')
 const names=files.map((x:{file:string})=>x.file).sort()
 expect(readdirSync('bank').filter(x=>x.endsWith('.mp3')).sort()).toEqual(names)
 expect(Object.values(map).flatMap(d=>d.zones?.map(z=>z.file)??[]).sort()).toEqual(names)
 for(const row of files){
  expect(row.licence).toBe('CC0-1.0')
  expect(createHash('sha256').update(readFileSync('bank/'+row.file)).digest('hex')).toBe(row.sha256)
 }
 for(const file of readdirSync('examples')){
  const song=compileSong(read('examples/'+file))
  const files=new SampleBank(map).files(song)
  expect(files.size).toBeGreaterThan(0)
  for(const file of files)expect(names).toContain(file)
 }
})
it('selects nearest roots, velocity layers and alternate takes independently',()=>{
 const soft=sampleZone(map,'grand',61,.3)
 expect(soft.root).toBe(60)
 expect(soft.file).not.toBe(sampleZone(map,'grand',61,.9).file)
 const takes=[1,2,3,4].map(i=>sampleZone(map,'riff',52,.8,i).file)
 expect(new Set(takes).size).toBe(3)
 expect(takes[3]).toBe(takes[0])
})
it('limits requests across preparations, retries failures and releases unused decoded files',async()=>{
 const bank=new SampleBank(map)
 const song=compileSong(read('examples/01-theme-piano.song.json'))
 let active=0,peak=0
 const fetcher=vi.fn(async()=>{peak=Math.max(peak,++active);await Promise.resolve();active--;return {ok:true,arrayBuffer:async()=>new ArrayBuffer(0)}}).mockResolvedValueOnce({ok:false})
 const context={decodeAudioData:async()=>({length:1,numberOfChannels:1})} as unknown as BaseAudioContext
 vi.stubGlobal('fetch',fetcher)
 try{
  await expect(bank.prepare(context,song)).rejects.toThrow(/Missing sample/)
  await Promise.all([bank.prepare(context,song),bank.prepare(context,song)])
  expect(peak).toBeLessThanOrEqual(2)
  expect(fetcher).toHaveBeenCalledTimes(bank.files(song).size+1)
  expect(bank.decodedBytes).toBe(4*bank.files(song).size)
  bank.retain([])
  expect(bank.decodedBytes).toBe(0)
 }finally{vi.unstubAllGlobals()}
})

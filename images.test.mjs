import test from 'node:test'
import assert from 'node:assert/strict'
import { promptParts } from './images.mjs'

const file = { uri: 'data:image/png;base64,AQID', name: 'clipboard', mention: { start: 0, end: 9, text: '[Image 1]' } }

test('clipboard bytes, not local paths, are delivered in order without generated placeholders', () => {
  const other = { uri: 'data:image/jpeg;base64,BA==', filename:'folder/p.jpg', mention:{start:10,end:19,text:'[Image 2]'} }
  const files = [file,other]
  const result = promptParts({text:'[Image 1] [Image 2] 比较这两张图',files})
  assert.equal(result.text, '比较这两张图')
  assert.deepEqual(result.images, [
    {type:'image',name:'clipboard',mediaType:'image/png',data:'AQID'},
    {type:'image',name:'p.jpg',mediaType:'image/jpeg',data:'BA=='},
  ])
  assert.equal(promptParts({text:'[Image 1] ',files:[file]}).text,'')
  assert.equal(promptParts({text:'literal [Image 1]',files:[file]}).text,'literal [Image 1]')
})

test('reject unsupported or malformed attachments as a unit', () => {
  for (const uri of ['file:///tmp/test.png','https://example.org/a.png','data:application/pdf;base64,AQID','data:image/png;base64,','data:image/png;base64,@@@@']) {
    assert.ok(promptParts({text:'caption',files:[file,{uri}]}).error)
  }
  assert.ok(promptParts({files:Array(21).fill(file)}).error)
  assert.ok(promptParts({files:[{uri:'data:image/png;base64,'+'A'.repeat(28*1024*1024)}]}).error)
})

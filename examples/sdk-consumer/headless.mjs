// examples/sdk-consumer/headless.mjs

import { createSimpleStt } from 'simplestt'
import { createMemoryRepository } from 'simplestt/storage'

const stt = await createSimpleStt({
  storage: createMemoryRepository(),
  closeStorage: true,
})
try {
  stt.edit('Draft from another application', {
    selectionStart: 5, selectionEnd: 5,
  })
  stt.flushEdit()
  await stt.save()
  console.log(stt.state.text)
} finally {
  await stt.dispose()
}

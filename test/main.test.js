import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React from 'react'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:3000' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.localStorage = dom.window.localStorage
globalThis.IS_REACT_ACT_ENVIRONMENT = true
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
const { render, screen, fireEvent, cleanup, waitFor, act } = await import('@testing-library/react')
const { default: FlashcardApp } = await import('../src/components/FlashcardApp.jsx')

afterEach(() => {
  cleanup()
  localStorage.clear()
  delete navigator.wakeLock
  delete document.hidden
})

const original = { id: 'word-1', word: 'Bonjour', pronunciation: '/bɔ̃.ʒuʁ/', part_of_speech: 'Thán từ', meaning: 'xin chào', example: 'Bonjour !', read_text: '', language: 'fr-FR', categories: ['Greeting'] }

function fixture({ failLoad = false, failSave = false, paginated = false, nextPage, initialWords = [original] } = {}) {
  const words = structuredClone(initialWords)
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, ...options })
    const body = options.body ? JSON.parse(options.body) : null
    if (url === '/api/data') return failLoad ? Response.json({ error: 'Cloud unavailable' }, { status: 503 }) : Response.json({ words, settings: { frontDelay: 4, backDelay: 4, autoSpeak: false }, nextCursor: paginated ? 1 : null })
    if (url === '/api/data?after=1') return nextPage ? nextPage() : Response.json({ words: [{ ...original, id: 'word-2', word: 'Salut' }], nextCursor: null })
    if (failSave) return Response.json({ error: 'Save failed' }, { status: 503 })
    if (options.method === 'POST') { const saved = { ...body, id: body.id || 'new-word' }; words.push(saved); return Response.json(saved, { status: 201 }) }
    if (options.method === 'DELETE') { words.splice(words.findIndex((word) => url.endsWith(word.id)), 1); return Response.json({ deleted: true }) }
    if (options.method === 'PUT' && url.includes('/words/')) { const word = words.find((item) => url.endsWith(item.id)); Object.assign(word, body); return Response.json(word) }
    return Response.json(body)
  }
  render(React.createElement(FlashcardApp, { user: { id: 'owner', email: 'owner@example.com' }, ready: true }))
  return { words, calls, recover() { failLoad = false; failSave = false } }
}

async function openDetail() {
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Lật thẻ' }))
  fireEvent.click(screen.getByRole('button', { name: 'Xem chi tiết' }))
}

test('unauthenticated view offers Google and does not expose local vocabulary', () => {
  localStorage.setItem('mot-flashcards-v1', JSON.stringify({ words: [original] }))
  render(React.createElement(FlashcardApp, { user: null, ready: true }))
  assert.ok(screen.getByRole('button', { name: 'Đăng nhập Google' }))
  assert.equal(screen.queryByText('Bonjour'), null)
  assert.equal(screen.queryByLabelText('Mật khẩu'), null)
})

test('missing configuration disables login instead of silently using local storage', () => {
  render(React.createElement(FlashcardApp, { user: null, ready: false }))
  assert.equal(screen.getByRole('button', { name: 'Đăng nhập Google' }).disabled, true)
  assert.ok(screen.getByRole('alert'))
})

test('loads cloud words and flips locally without another API request', async () => {
  const { calls } = fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Lật thẻ' }))
  assert.ok(screen.getByText('xin chào'))
  assert.equal(calls.length, 1)
})

test('loads every cloud page in order for study navigation', async () => {
  const cloud = fixture({ paginated: true })
  await screen.findByText('Bonjour')
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Sau' }).disabled, false))
  fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
  await screen.findByText('Salut')
  assert.equal(cloud.calls.length, 2)
})

test('allows studying loaded cards while keeping full-library actions disabled until loading finishes', async () => {
  let resolvePage
  const pendingPage = new Promise((resolve) => { resolvePage = resolve })
  fixture({ paginated: true, nextPage: () => pendingPage })
  try {
    await screen.findByText('Bonjour')
    assert.match(screen.getByRole('status').textContent, /đang tải/i)
    assert.equal(screen.getByRole('button', { name: 'Từ vựng' }).disabled, true)
    assert.equal(screen.getByRole('button', { name: 'Nhập tệp' }).disabled, true)
    fireEvent.click(screen.getByRole('button', { name: 'Lật thẻ' }))
    assert.ok(screen.getByText('xin chào'))
    assert.equal(screen.getByRole('button', { name: 'Xem chi tiết' }).disabled, true)
    await act(async () => resolvePage(Response.json({ words: [{ ...original, id: 'word-2', word: 'Salut' }], nextCursor: null })))
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Từ vựng' }).disabled, false))
    assert.equal(screen.getByRole('button', { name: 'Nhập tệp' }).disabled, false)
    assert.equal(screen.getByRole('button', { name: 'Xem chi tiết' }).disabled, false)
    fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
    assert.ok(screen.getByText('Salut'))
  } finally {
    resolvePage(Response.json({ words: [], nextCursor: null }))
  }
})

test('a later page failure reports the error and permits a complete retry', async () => {
  let fail = true
  fixture({ paginated: true, nextPage: () => fail
    ? Response.json({ error: 'Page unavailable' }, { status: 503 })
    : Response.json({ words: [{ ...original, id: 'word-2', word: 'Salut' }], nextCursor: null }) })
  await screen.findByText('Page unavailable')
  assert.equal(screen.getByRole('button', { name: 'Nhập tệp' }).disabled, true)
  fail = false
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await screen.findByText('Bonjour')
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Nhập tệp' }).disabled, false))
  fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
  assert.ok(screen.getByText('Salut'))
})

test('jumps to a card by its one-based number and pauses automatic review', async () => {
  fixture({ paginated: true })
  await screen.findByText('Bonjour')
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Từ vựng' }).disabled, false))
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  const input = screen.getByLabelText('Số thứ tự từ vựng')
  act(() => input.focus())
  fireEvent.change(input, { target: { value: '2' } })
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
  assert.ok(screen.getByText('Salut'))
  assert.equal(input.value, '2')
  assert.equal(screen.getByRole('button', { name: 'Tự động' }).getAttribute('aria-pressed'), 'false')
})

test('rejects invalid card numbers and keeps the current card', async () => {
  fixture({ paginated: true })
  await screen.findByText('Bonjour')
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Từ vựng' }).disabled, false))
  const input = screen.getByLabelText('Số thứ tự từ vựng')
  for (const value of ['', '0', '3', '1.5', '-1']) {
    act(() => input.focus())
    fireEvent.change(input, { target: { value } })
    act(() => input.blur())
    assert.ok(screen.getByText('Bonjour'))
    assert.equal(input.value, '1')
    assert.match(screen.getByRole('alert').textContent, /từ 1 đến 2/i)
  }
})

test('wraps manual navigation between the first and last cards', async () => {
  fixture({ paginated: true })
  await screen.findByText('Bonjour')
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Từ vựng' }).disabled, false))
  fireEvent.click(screen.getByRole('button', { name: 'Trước' }))
  assert.ok(screen.getByText('Salut'))
  assert.equal(screen.getByLabelText('Số thứ tự từ vựng').value, '2')
  fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
  assert.ok(screen.getByText('Bonjour'))
  assert.equal(screen.getByLabelText('Số thứ tự từ vựng').value, '1')
})

test('jumps to and wraps at card 2742', async () => {
  const words = Array.from({ length: 2742 }, (_, index) => ({ ...original, id: `word-${index + 1}`, word: `word-${index + 1}` }))
  fixture({ initialWords: words })
  await screen.findByText('word-1')
  const input = screen.getByLabelText('Số thứ tự từ vựng')
  act(() => input.focus())
  fireEvent.change(input, { target: { value: '2742' } })
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
  assert.ok(screen.getByText('word-2742'))
  fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
  assert.ok(screen.getByText('word-1'))
  fireEvent.click(screen.getByRole('button', { name: 'Trước' }))
  assert.ok(screen.getByText('word-2742'))
})

test('does not wrap into an incomplete set while the remaining cards load', async () => {
  let resolvePage
  const pendingPage = new Promise((resolve) => { resolvePage = resolve })
  fixture({ paginated: true, nextPage: () => pendingPage, initialWords: [original, { ...original, id: 'word-2', word: 'Salut' }] })
  try {
    await screen.findByText('Bonjour')
    assert.equal(screen.getByRole('button', { name: 'Trước' }).disabled, true)
    fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
    assert.ok(screen.getByText('Salut'))
    assert.equal(screen.getByRole('button', { name: 'Sau' }).disabled, true)
    const input = screen.getByLabelText('Số thứ tự từ vựng')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '3' } })
    act(() => input.blur())
    assert.match(screen.getByRole('alert').textContent, /số từ đã tải/i)
    await act(async () => resolvePage(Response.json({ words: [{ ...original, id: 'word-3', word: 'Merci' }], nextCursor: null })))
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Trước' }).disabled, false))
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }))
    assert.ok(screen.getByText('Bonjour'))
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }))
    assert.ok(screen.getByText('Merci'))
  } finally {
    resolvePage(Response.json({ words: [], nextCursor: null }))
  }
})

test('auto review flips on schedule, stops at the last card, and pauses for manual actions', async (context) => {
  fixture()
  await screen.findByText('Bonjour')
  context.mock.timers.enable({ apis: ['setTimeout'] })
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await act(async () => { context.mock.timers.tick(4000) })
  assert.ok(screen.getByText('xin chào'))
  await act(async () => { context.mock.timers.tick(4000) })
  assert.equal(screen.getByRole('button', { name: 'Tự động' }).getAttribute('aria-pressed'), 'false')
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  fireEvent.click(screen.getByRole('button', { name: 'Lật thẻ' }))
  assert.equal(screen.getByRole('button', { name: 'Tự động' }).getAttribute('aria-pressed'), 'false')
})

test('auto review requests a screen wake lock and releases it on pause or when the tab is hidden', async () => {
  let requests = 0
  let releases = 0
  const lock = new window.EventTarget()
  lock.release = async () => { releases += 1; lock.dispatchEvent(new window.Event('release')) }
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
    request: async (type) => { assert.equal(type, 'screen'); requests += 1; return lock },
  } })
  fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await waitFor(() => assert.equal(requests, 1))
  fireEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  await waitFor(() => assert.equal(releases, 1))
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await waitFor(() => assert.equal(requests, 2))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  fireEvent(document, new window.Event('visibilitychange'))
  await waitFor(() => assert.equal(releases, 2))
  assert.equal(screen.getByRole('button', { name: 'Tự động' }).getAttribute('aria-pressed'), 'false')
})

test('releases a wake lock that arrives after automatic review has stopped', async () => {
  let resolveLock
  let releases = 0
  const pending = new Promise((resolve) => { resolveLock = resolve })
  const lock = new window.EventTarget()
  lock.release = async () => { releases += 1 }
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: () => pending } })
  fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  fireEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  await act(async () => resolveLock(lock))
  assert.equal(releases, 1)
})

test('warns when the wake lock is unavailable or rejected without stopping auto review', async () => {
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
    request: async () => { throw new Error('Permission denied') },
  } })
  fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await screen.findByText(/không thể giữ màn hình sáng/i)
  assert.equal(screen.getByRole('button', { name: 'Dừng' }).getAttribute('aria-pressed'), 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  delete navigator.wakeLock
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await screen.findByText(/không hỗ trợ giữ màn hình sáng/i)
  assert.equal(screen.getByRole('button', { name: 'Dừng' }).getAttribute('aria-pressed'), 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  const lock = new window.EventTarget()
  lock.release = async () => {}
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => lock } })
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await act(async () => {})
  assert.equal(Boolean(screen.queryByText(/không hỗ trợ giữ màn hình sáng/i)), false)
})

test('auto review releases the wake lock when the last card finishes', async (context) => {
  let releases = 0
  const lock = new window.EventTarget()
  lock.release = async () => { releases += 1 }
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => lock } })
  fixture()
  await screen.findByText('Bonjour')
  context.mock.timers.enable({ apis: ['setTimeout'] })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Tự động' })))
  await act(async () => { context.mock.timers.tick(4000) })
  await act(async () => { context.mock.timers.tick(4000) })
  assert.equal(releases, 1)
  assert.equal(screen.getByRole('button', { name: 'Tự động' }).getAttribute('aria-pressed'), 'false')
})

test('warns if the system releases the wake lock during auto review', async () => {
  let requested = false
  const lock = new window.EventTarget()
  lock.release = async () => {}
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
    request: async () => { requested = true; return lock },
  } })
  fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Tự động' }))
  await waitFor(() => assert.equal(requested, true))
  await act(async () => lock.dispatchEvent(new window.Event('release')))
  await screen.findByText(/không thể giữ màn hình sáng/i)
  assert.equal(screen.getByRole('button', { name: 'Dừng' }).getAttribute('aria-pressed'), 'true')
})

test('review settings persist to cloud and are reused when reopening settings', async () => {
  const cloud = fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Cài đặt' }))
  fireEvent.change(screen.getByLabelText('Mặt trước'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('Mặt sau'), { target: { value: '7' } })
  fireEvent.click(screen.getByLabelText('Tự đọc mặt sau'))
  fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt' }))
  await waitFor(() => assert.equal(screen.queryByRole('dialog') === null, true))
  const saved = cloud.calls.find((call) => call.url === '/api/data/settings')
  assert.deepEqual(JSON.parse(saved.body), { frontDelay: 2, backDelay: 7, autoSpeak: true })
  fireEvent.click(screen.getByRole('button', { name: 'Cài đặt' }))
  assert.equal(screen.getByLabelText('Mặt trước').value, '2')
  assert.equal(screen.getByLabelText('Tự đọc mặt sau').checked, true)
})

test('cloud load errors offer retry and never fall back to local vocabulary', async () => {
  const cloud = fixture({ failLoad: true })
  await screen.findByText('Cloud unavailable')
  assert.equal(screen.queryByText('Bonjour'), null)
  cloud.recover()
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await screen.findByText('Bonjour')
})

test('detail edits preserve other fields and clear categories through the API', async () => {
  const cloud = fixture()
  await openDetail()
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa từ vựng' }))
  fireEvent.change(screen.getByLabelText('Nghĩa'), { target: { value: 'hello' } })
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => assert.equal(cloud.words[0].meaning, 'hello'))
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Lưu' }), null))
  assert.equal(cloud.words[0].pronunciation, original.pronunciation)
  assert.deepEqual(cloud.words[0].categories, [])
  assert.equal(localStorage.getItem('mot-flashcards-v1'), null)
})

test('failed save retains the draft and allows retry', async () => {
  const cloud = fixture({ failSave: true })
  await openDetail()
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa từ vựng' }))
  fireEvent.change(screen.getByLabelText('Nghĩa'), { target: { value: 'draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await screen.findByText('Save failed')
  assert.equal(screen.getByLabelText('Nghĩa').value, 'draft')
  assert.equal(cloud.words[0].meaning, original.meaning)
  cloud.recover()
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Lưu' }), null))
})

test('delete requires confirmation and leaves the empty state', async () => {
  const cloud = fixture()
  await openDetail()
  fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa từ vựng' }))
  fireEvent.click(screen.getByRole('button', { name: 'Xóa từ vựng' }))
  assert.equal(cloud.words.length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận xóa' }))
  await screen.findByText('Chưa có từ vựng')
  assert.equal(cloud.words.length, 0)
})

test('CSV import previews accents and saves quoted fields to cloud', async () => {
  const cloud = fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Nhập tệp' }))
  fireEvent.change(screen.getByLabelText('Chọn tệp'), { target: { files: [{ name: 'lesson.csv', size: 200, text: async () => 'Từ gốc,Nghĩa,Ví dụ đơn giản\nété,mùa hè,"Oui, été !"' }] } })
  await screen.findByDisplayValue('été')
  assert.equal(cloud.words.length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận nhập' }))
  await screen.findByText('Đã thêm 1, cập nhật 0, bỏ qua 0.')
  assert.equal(cloud.words[1].word, 'été')
  assert.equal(cloud.words[1].example, 'Oui, été !')
})

test('duplicate CSV import can update mapped fields without clearing unmapped fields', async () => {
  const cloud = fixture()
  await screen.findByText('Bonjour')
  fireEvent.click(screen.getByRole('button', { name: 'Nhập tệp' }))
  fireEvent.change(screen.getByLabelText('Chọn tệp'), { target: { files: [{ name: 'lesson.csv', size: 100, text: async () => 'Từ gốc,Nghĩa\nBonjour,hello' }] } })
  await screen.findByDisplayValue('hello')
  fireEvent.change(screen.getByLabelText('Xử lý từ trùng dòng 2'), { target: { value: 'update' } })
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận nhập' }))
  await screen.findByText('Đã thêm 0, cập nhật 1, bỏ qua 0.')
  assert.equal(cloud.words.length, 1)
  assert.equal(cloud.words[0].meaning, 'hello')
  assert.equal(cloud.words[0].pronunciation, original.pronunciation)
  assert.deepEqual(cloud.words[0].categories, ['Greeting'])
})
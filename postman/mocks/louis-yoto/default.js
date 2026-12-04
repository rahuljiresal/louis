const http = require('http')
let oauthCalls = 0
const seed = { cardId: 'card1', title: 'Existing', content: { version: 'v1', chapters: [{ key: '01', title: 'Old', display: { icon16x16: 'yoto:#old' }, tracks: [{ key: '01', title: 'Old', trackUrl: 'yoto:#audio', type: 'audio', format: 'aac', duration: 20, fileSize: 100, overlayLabel: '1', display: { icon16x16: 'yoto:#old' } }] }] }, metadata: { title: 'Existing', author: 'Preserved author', note: 'keep note', cover: { imageL: 'yoto:#oldcover' }, media: { duration: 20, fileSize: 100, readableFileSize: 1 } } }
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://mock'); const path = url.pathname
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  let card = (await pm.state.get('louis-yoto-card')) || seed
  if (req.method === 'GET' && path === '/__mock/oauth-count') return json(200, { count: oauthCalls })
  if (req.method === 'POST' && path === '/oauth/token') {
    oauthCalls++
    await new Promise(resolve => setTimeout(resolve, 75))
    const access = `e30.${Buffer.from(JSON.stringify({ sub: 'oauth-fixture-user' })).toString('base64url')}.signature`
    return json(200, { access_token: access, refresh_token: 'fixture-rotating-refresh', token_type: 'Bearer', expires_in: 3600 })
  }
  if (req.method === 'GET' && path === '/10.x/pixel-art/png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(32)])) }
  if (req.method === 'GET' && path === '/icons') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end("populate_icon_modal('123', 'animals', 'cat', 'pet', 'artist', '2')") }
  if (req.method === 'GET' && path === '/static/uploads/123.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(32)])) }
  if (req.method === 'GET' && path.startsWith('/static/uploads/')) return json(404, { message: 'Icon not found' })
  if (req.method === 'GET' && path === '/youtube/v3/videos') return json(200, { items: [{ id: 'dQw4w9WgXcQ', snippet: { title: 'Song', channelTitle: 'Artist', publishedAt: '', description: '', thumbnails: {} }, contentDetails: { duration: 'PT2M' } }] })
  if (req.method === 'POST' && path === '/media/displayIcons/user/me/upload') return json(200, { displayIcon: { mediaId: 'community-cat' } })
  if (req.method === 'GET' && path === '/content/cardmulti') {
    const multi = (await pm.state.get('louis-yoto-cardmulti')) || JSON.parse(JSON.stringify(seed))
    multi.cardId = 'cardmulti'
    if (multi.content.chapters[0].tracks.length === 1) multi.content.chapters[0].tracks.push({ ...multi.content.chapters[0].tracks[0], key: '02', title: 'Second', display: { icon16x16: 'yoto:#second' } })
    return json(200, { card: multi })
  }
  if (req.method === 'GET' && path === '/content/card2') return json(200, { card: await pm.state.get('louis-yoto-card2') })
  if (req.method === 'GET' && path === '/media/transcode/audio/uploadUrl') return json(200, { upload: { uploadId: 'fixture-upload', uploadUrl: null } })
  if (req.method === 'GET' && path === '/media/upload/fixture-upload/transcoded') return json(200, { transcode: { transcodedSha256: 'newaudio', transcodedInfo: { duration: 1, fileSize: 100, format: 'aac', channels: 2 }, progress: { phase: 'complete', percent: 100 } } })
  if (req.method === 'GET' && path === '/content/mine') {
    if (!String(req.headers.authorization || '').endsWith('.signature')) return json(401, { message: 'Invalid token' })
    return json(200, { cards: [{ cardId: 'card1', title: 'Existing' }] })
  }
  if (req.method === 'GET' && path === '/content/card1') return json(200, { card })
  if (req.method === 'GET' && path === '/media/displayIcons/user/yoto') return json(200, { displayIcons: [{ mediaId: 'public-cat', title: 'Cat', publicTags: ['cat'], url: 'https://example.com/cat.png' }] })
  if (req.method === 'GET' && path === '/media/displayIcons/user/me') return json(200, { displayIcons: [{ mediaId: 'own-dog', title: 'Dog', publicTags: ['dog'] }] })
  if (req.method === 'POST' && path === '/media/coverImage/user/me/upload') return json(200, { mediaUrl: 'yoto:#newcover' })
  if (req.method === 'POST' && path === '/content') {
    const id = req.body.cardId || 'card2'; card = { ...(id === 'card1' ? card : {}), ...req.body, cardId: id }; await pm.state.set(id === 'card1' ? 'louis-yoto-card' : id === 'cardmulti' ? 'louis-yoto-cardmulti' : 'louis-yoto-card2', card)
    await pm.state.set('louis-yoto-last-post', req.body); return json(200, { card: { cardId: id } })
  }
  if (req.method === 'GET' && path === '/__mock/state') return json(200, { card, lastPost: await pm.state.get('louis-yoto-last-post') })
  return json(501, { message: 'Not modeled' })
}).listen(process.env.PORT || 4500)

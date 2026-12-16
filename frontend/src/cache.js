// Simple in-memory TTL cache with in-flight promise deduplication
const _store = {}
const _inflight = {}

export function memCache(key, ttlMs, fn) {
  const hit = _store[key]
  if (hit && Date.now() - hit.t < ttlMs) return Promise.resolve(hit.v)
  if (_inflight[key]) return _inflight[key]

  _inflight[key] = Promise.resolve()
    .then(() => fn())
    .then(v => {
      _store[key] = { v, t: Date.now() }
      delete _inflight[key]
      return v
    })
    .catch(err => {
      delete _inflight[key]
      throw err
    })

  return _inflight[key]
}

export function bust(...keys) {
  keys.forEach(k => {
    delete _store[k]
    delete _inflight[k]
  })
}

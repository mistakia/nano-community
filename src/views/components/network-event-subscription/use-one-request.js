import { useRef, useState } from 'react'

// One request at a time, so a double click never sends an action twice. The
// ref turns away a second click landing before the disabled button renders;
// is_busy alone would let it through. run returns undefined when it turns a
// call away.
export default function use_one_request() {
  const is_running = useRef(false)
  const [is_busy, set_is_busy] = useState(false)

  const run = async (action) => {
    if (is_running.current) return
    is_running.current = true
    set_is_busy(true)
    try {
      return await action()
    } finally {
      is_running.current = false
      set_is_busy(false)
    }
  }

  return [is_busy, run]
}

/* global navigator */
import React, { useState } from 'react'
import PropTypes from 'prop-types'
import Button from '@mui/material/Button'

// A value shown once, with a copy button.
export default function SecretValue({ value }) {
  const [is_copied, set_is_copied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      set_is_copied(true)
    } catch {
      set_is_copied(false)
    }
  }
  return (
    <div className='event-subscription__secret'>
      <code>{value}</code>
      <Button size='small' variant='outlined' onClick={copy}>
        {is_copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

SecretValue.propTypes = {
  value: PropTypes.string.isRequired
}

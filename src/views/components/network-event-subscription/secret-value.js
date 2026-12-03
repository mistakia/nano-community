/* global navigator */
import React, { useState } from 'react'
import PropTypes from 'prop-types'
import Button from '@mui/material/Button'

// A value shown once, with a copy button.
export default function SecretValue({ value }) {
  // null until a copy is tried, then 'Copied' or the failure hint.
  const [copy_state, set_copy_state] = useState(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      set_copy_state('Copied')
    } catch {
      set_copy_state('Copy failed — select the text')
    }
  }
  return (
    <div className='event-subscription__secret'>
      <code>{value}</code>
      <Button size='small' variant='outlined' onClick={copy}>
        {copy_state || 'Copy'}
      </Button>
    </div>
  )
}

SecretValue.propTypes = {
  value: PropTypes.string.isRequired
}

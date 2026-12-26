import React from 'react'
import PropTypes from 'prop-types'

import { localStorageAdapter } from '@core/utils'
import Routes from '@views/routes'
import Notification from '@components/notification'
import Menu from '@components/menu'

import '@styles/normalize.css'
import '@styles/theme.styl'
import '@styles/typography.styl'
import '@styles/doc.styl'
import '@styles/header.styl'
import '@styles/markdown.styl'
import '@styles/toggle-button-group.styl'
import '@styles/table.styl'

export default class App extends React.Component {
  async componentDidMount() {
    const token = await localStorageAdapter.getItem('token')
    const key = await localStorageAdapter.getItem('key')
    this.props.init({ token, key })
    this.props.getRepresentatives()
    this.props.getNetworkStats()
    this.props.getGithubEvents()
    this.props.getWeight()
  }

  render() {
    return (
      <>
        {/* The page column content-ready watches (src/core/content-ready.js).
            display: contents gives it no box, so layout is unchanged. */}
        <div className='page-content-container' style={{ display: 'contents' }}>
          <Routes />
        </div>
        <Menu />
        <Notification />
      </>
    )
  }
}

App.propTypes = {
  init: PropTypes.func,
  getNetworkStats: PropTypes.func,
  getGithubEvents: PropTypes.func,
  getRepresentatives: PropTypes.func,
  getWeight: PropTypes.func
}

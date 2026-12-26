import React from 'react'
import PropTypes from 'prop-types'
import BigNumber from 'bignumber.js'
import { Link } from 'react-router-dom'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Chip from '@mui/material/Chip'
import Tooltip from '@mui/material/Tooltip'
import Skeleton from '@mui/material/Skeleton'
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord'
import IconButton from '@mui/material/IconButton'
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone'

import { timeago } from '@core/utils'
import {
  are_subscriptions_open,
  subscription_form_path
} from '@core/network-event-subscriptions'
import { REPRESENTATIVE_CEMENTED_BEHIND_BLOCKS } from '#common/network-event-types.mjs'

import './representative-alerts.styl'

const ITEMS_LIMIT = 7

const getTooltipText = (type) => {
  switch (type) {
    case 'offline':
      return 'Representative has stopped voting and appears offline.'

    case 'behind':
      return `Representative has fallen behind or is bootstrapping. The cutoff is a cemented count more than ${REPRESENTATIVE_CEMENTED_BEHIND_BLOCKS.toLocaleString()} blocks behind. (via telemetry)`

    case 'overweight':
      return "Representative has beyond 3M Nano voting weight. Delegators should consider distributing the weight to improve the network's resilience and value."

    case 'low uptime':
      return 'Representative has been offline more than 25% in the last 14 days.'
  }
}

export default class RepresentativeAlerts extends React.Component {
  constructor(props) {
    super(props)

    this.state = {
      expanded: false
    }
  }

  handleClick = () => {
    this.setState({ expanded: !this.state.expanded })
  }

  render() {
    const { items, representatives_is_loading, onlineWeight } = this.props

    return (
      <>
        <TableContainer className='representatives__alerts'>
          <Table size='small'>
            <TableHead>
              <TableRow>
                <TableCell>Representative</TableCell>
                <TableCell>Issue</TableCell>
                <TableCell align='right'>Last Online</TableCell>
                <TableCell align='right'>Weight</TableCell>
                <TableCell align='right'>% Online Weight</TableCell>
                <TableCell align='right'>Behind</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {representatives_is_loading && (
                <TableRow className='skeleton-block'>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                  <TableCell>
                    <Skeleton height={30} />
                  </TableCell>
                </TableRow>
              )}
              {(this.state.expanded ? items : items.slice(0, ITEMS_LIMIT)).map(
                (row, idx) => (
                  <TableRow key={idx} className={row.type}>
                    <TableCell component='th' scope='row'>
                      <Link to={`/${row.account.account}`}>
                        {row.account.alias ||
                          `${row.account.account.slice(0, 15)}...`}
                      </Link>
                      {are_subscriptions_open && (
                        <Tooltip title='Get alerts for this representative'>
                          <IconButton
                            size='small'
                            className='rep__alert-bell'
                            component={Link}
                            to={subscription_form_path({
                              representative_account: row.account.account
                            })}>
                            <NotificationsNoneIcon fontSize='small' />
                          </IconButton>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell>
                      <Tooltip title={getTooltipText(row.type)}>
                        <Chip
                          className={`rep__alert ${row.type}`}
                          size='small'
                          label={row.type}
                        />
                      </Tooltip>
                    </TableCell>
                    <TableCell
                      className='rep__alert-metric offline'
                      align='right'>
                      {row.account.is_online ? (
                        <FiberManualRecordIcon className='green' />
                      ) : row.account.last_online || row.account.last_seen ? (
                        // last_online is 0 for reps not seen online in the tracked window
                        timeago.format(
                          (row.account.last_online || row.account.last_seen) *
                            1000,
                          'nano_short'
                        )
                      ) : (
                        ''
                      )}
                    </TableCell>
                    <TableCell className='rep__alert-metric' align='right'>
                      {BigNumber(
                        row.account.getIn(['account_meta', 'weight'], 0)
                      )
                        .shiftedBy(-30)
                        .toFormat(0)}
                    </TableCell>
                    <TableCell className='rep__alert-metric' align='right'>
                      {row.account.getIn(['account_meta', 'weight'], 0) &&
                      onlineWeight
                        ? `${BigNumber(
                            row.account.getIn(['account_meta', 'weight'], 0)
                          )
                            .dividedBy(onlineWeight)
                            .multipliedBy(100)
                            .toFormat(2)} %`
                        : '-'}
                    </TableCell>
                    <TableCell className='rep__alert-metric' align='right'>
                      {row.account.getIn(
                        ['telemetry', 'cemented_behind'],
                        -1
                      ) >= 0
                        ? BigNumber(
                            row.account.getIn(['telemetry', 'cemented_behind'])
                          ).toFormat(0)
                        : '-'}
                    </TableCell>
                  </TableRow>
                )
              )}
              {items.length > ITEMS_LIMIT && (
                <TableRow className='table__expand' onClick={this.handleClick}>
                  <TableCell colSpan={6}>
                    {this.state.expanded
                      ? 'Collapse'
                      : `Show ${items.length - ITEMS_LIMIT} more`}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <div className='rep__alerts-guide'>
            Delegated to one of these? Switching is free, and your funds never
            move.{' '}
            <Link to='/getting-started-users/choosing-a-representative'>
              How to choose a representative →
            </Link>
          </div>
        </TableContainer>
      </>
    )
  }
}

RepresentativeAlerts.propTypes = {
  items: PropTypes.array,
  representatives_is_loading: PropTypes.bool,
  onlineWeight: PropTypes.number
}

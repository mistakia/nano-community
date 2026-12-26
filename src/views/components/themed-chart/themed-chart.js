import React from 'react'
import PropTypes from 'prop-types'
import ReactEChartsCore from 'echarts-for-react/lib/core'

import { use_color_theme } from '@core/color-theme'

// echarts draws on a canvas, so the site's CSS variables cannot reach it. Each
// colour theme is an echarts theme instead, and this wrapper hands the active
// one to every chart. It is a drop-in for echarts-for-react's core component.
//
// The light theme is echarts' own default, which the charts were drawn
// against. The dark values repeat the hex values of the matching roles in
// src/styles/variables.styl: ink, muted ink, rule, faint rule and paper.
export const CHART_COLORS = {
  light: { ink_strong: '#333333' },
  dark: { ink_strong: '#ececec' }
}

const DARK_THEME_NAME = 'nano-dark'

const dark_axis = {
  axisLine: { lineStyle: { color: '#3a3a3a' } },
  axisTick: { lineStyle: { color: '#3a3a3a' } },
  axisLabel: { color: '#9a9a9a' },
  splitLine: { lineStyle: { color: ['#2a2a2a'] } },
  splitArea: { areaStyle: { color: ['transparent'] } },
  nameTextStyle: { color: '#9a9a9a' }
}

const DARK_THEME = {
  backgroundColor: 'transparent',
  textStyle: { color: '#c8c8c8' },
  title: {
    textStyle: { color: '#ececec' },
    subtextStyle: { color: '#9a9a9a' }
  },
  legend: { textStyle: { color: '#c8c8c8' }, inactiveColor: '#555555' },
  tooltip: {
    backgroundColor: '#1f1f1f',
    borderColor: '#3a3a3a',
    textStyle: { color: '#e0e0e0' }
  },
  categoryAxis: dark_axis,
  valueAxis: dark_axis,
  logAxis: dark_axis,
  timeAxis: dark_axis,
  singleAxis: dark_axis,
  visualMap: { textStyle: { color: '#c8c8c8' } },
  calendar: {
    itemStyle: { color: 'transparent', borderColor: '#2a2a2a' },
    splitLine: { lineStyle: { color: '#3a3a3a' } },
    dayLabel: { color: '#9a9a9a' },
    monthLabel: { color: '#9a9a9a' },
    yearLabel: { color: '#9a9a9a' }
  },
  dataZoom: {
    textStyle: { color: '#9a9a9a' },
    borderColor: '#3a3a3a',
    fillerColor: 'rgba(94, 164, 240, 0.15)'
  }
}

const registered = new WeakSet()

// The active colour scheme, 'light' or 'dark'. Renders again when it changes.
export function use_chart_scheme() {
  return use_color_theme().scheme
}

// echarts draws its loading spinner on the canvas, which leaves nothing in the
// DOM, so a wrapper carries the content-ready marker while showLoading is set
// (src/core/content-ready.js). Every caller's showLoading is its data request's
// pending flag, cleared on failure. The marker sits on a box-less wrapper, not
// the chart's className, because echarts-for-react re-creates the chart when
// its className changes.
export default function ThemedChart({ echarts, ...props }) {
  const scheme = use_chart_scheme()
  if (!registered.has(echarts)) {
    echarts.registerTheme(DARK_THEME_NAME, DARK_THEME)
    registered.add(echarts)
  }

  return (
    <div
      className={props.showLoading ? 'skeleton-block' : undefined}
      style={{ display: 'contents' }}>
      <ReactEChartsCore
        echarts={echarts}
        theme={scheme === 'dark' ? DARK_THEME_NAME : undefined}
        {...props}
      />
    </div>
  )
}

ThemedChart.propTypes = {
  echarts: PropTypes.object.isRequired,
  showLoading: PropTypes.bool
}

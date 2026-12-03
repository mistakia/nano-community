import { createTheme } from '@mui/material/styles'

// The site's Material-UI themes, shared by the portal and the standalone task
// board client so both render the same buttons and tooltips.
//
// One Material-UI theme per colour scheme. src/core/color-theme.js resolves the
// reader's scheme and writes it as `data-theme` on <html>, which the site's
// palette (src/styles/theme.styl) is keyed to; the app hands Material-UI the
// matching theme. Material-UI's CSS-variables mode would do the same, but it
// inlines several hundred --mui-* variables for both schemes into every
// prerendered page, which overran the page budget.
//
// The two palettes repeat the hex values of the matching roles in
// src/styles/variables.styl, because Material-UI derives hover and disabled
// shades from them at build time and cannot read a CSS variable. The style
// overrides use the site's CSS variables directly.
const palettes = {
  light: {
    mode: 'light',
    primary: { main: '#1976d2' },
    background: { default: '#f0f0f0', paper: '#ffffff' },
    text: { primary: 'rgba(0, 0, 0, 0.87)' }
  },
  dark: {
    mode: 'dark',
    primary: { main: '#5ea4f0' },
    background: { default: '#161616', paper: '#1f1f1f' },
    text: { primary: '#e0e0e0', secondary: '#9a9a9a' },
    divider: '#2a2a2a'
  }
}

const components = {
  // Keyboard focus shows the hover look instead of a pulsing ripple.
  MuiButton: {
    defaultProps: {
      disableFocusRipple: true
    },
    styleOverrides: {
      root: {
        fontFamily: "'IBM Plex Mono', monospace",
        border: '1px solid var(--control-border)',
        color: 'var(--control-ink)',
        '&:hover, &.Mui-focusVisible': {
          color: 'var(--accent)',
          backgroundColor: 'var(--paper)',
          border: '1px solid var(--control-border)',
          boxShadow: 'var(--offset-shadow) 4px 4px 0px 0px'
        }
      }
    }
  },
  MuiTooltip: {
    styleOverrides: {
      tooltip: {
        color: 'var(--body-ink)',
        backgroundColor: 'var(--paper)',
        fontSize: 12,
        lineHeight: '18px',
        border: '1px solid var(--control-border)',
        boxShadow: 'var(--offset-shadow) 4px 4px 0px 0px'
      }
    }
  },
  // Menus render outside the board, so they take the page's own face.
  MuiMenuItem: {
    styleOverrides: {
      root: {
        fontFamily: 'inherit',
        fontSize: 13
      }
    }
  },
  // The representatives grid is prerendered with the light theme's styles. Its
  // ink, rules and header ground read the site's CSS variables, so the
  // prerendered page is already right for a dark reader before the app loads.
  MuiDataGrid: {
    styleOverrides: {
      root: {
        color: 'var(--control-ink)',
        '--DataGrid-rowBorderColor': 'var(--rule-faint)',
        // Set here rather than through the theme's DataGrid mixins, which
        // run colour math that a CSS variable cannot go through.
        '--DataGrid-containerBackground': 'var(--ground)',
        '--DataGrid-pinnedBackground': 'var(--ground)'
      }
    }
  },
  MuiAvatarGroup: {
    styleOverrides: {
      root: {
        flexDirection: 'row'
      }
    }
  }
}

// Material-UI components are instrument chrome, so they take the site's mono
// face: the representatives grid, chips, inputs and menus. Prose keeps Inter
// through the site's own stylesheets.
const typography = {
  fontFamily: "'IBM Plex Mono', monospace"
}

const themes = {
  light: createTheme({ palette: palettes.light, components, typography }),
  dark: createTheme({ palette: palettes.dark, components, typography })
}

export default themes

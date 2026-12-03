import { createTheme } from '@mui/material/styles'

// The site's Material-UI theme, shared by the portal and the standalone task
// board client so both render the same buttons and tooltips.
//
// Material-UI owns the colour theme. `colorSchemeSelector: 'data-theme'` makes
// its ThemeProvider write `data-theme="light|dark"` on <html>, defaulting to
// the system setting and storing a choice under `mui-mode`, and the site's
// palette (src/styles/theme.styl) is keyed to the same attribute. The
// pre-paint script in index.html reads the same key so a reload never flashes.
//
// The two palettes below repeat the hex values of the matching roles in
// src/styles/variables.styl, because Material-UI derives hover and disabled
// shades from them at build time and cannot read a CSS variable. The style
// overrides use the site's CSS variables directly.
const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'data-theme' },
  colorSchemes: {
    light: {
      palette: {
        primary: { main: '#1976d2' },
        background: { default: '#f0f0f0', paper: '#ffffff' },
        text: { primary: 'rgba(0, 0, 0, 0.87)' }
      }
    },
    dark: {
      palette: {
        primary: { main: '#5ea4f0' },
        background: { default: '#161616', paper: '#1f1f1f' },
        text: { primary: '#e0e0e0', secondary: '#9a9a9a' },
        divider: '#2a2a2a'
      }
    }
  },
  components: {
    // Keyboard focus shows the hover look instead of a pulsing ripple.
    MuiButton: {
      defaultProps: {
        disableFocusRipple: true
      },
      styleOverrides: {
        root: {
          fontFamily: "'IBM Plex Mono', monospace",
          border: '1px solid var(--control-border)',
          color: 'var(--mui-palette-text-primary)',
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
    MuiAvatarGroup: {
      styleOverrides: {
        root: {
          flexDirection: 'row'
        }
      }
    }
  }
})

export default theme

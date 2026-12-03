#!/usr/bin/env node

/**
 * Fails when a stylesheet writes a colour anywhere but src/styles/variables.styl,
 * or names a Stylus variable nothing declares.
 *
 * THE BAN. A theme is only as complete as the palette. A hex, an rgb() or a
 * named colour in a component stylesheet paints the same value in light and
 * dark, so every literal outside the palette is a place the dark theme is
 * wrong. See STYLE.md § Colour.
 *
 * THE UNDECLARED VARIABLE. Stylus does not raise on an undeclared variable. It
 * writes the bare `$name` into the CSS, the browser drops the declaration, and
 * the build is green. Every stylesheet is compiled the way webpack compiles it
 * and the CSS is searched for a leaked `$`.
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import stylus from 'stylus'
import nib from 'nib'

import { isMain } from '#common'

const repo_root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const PALETTE_FILE = path.join(repo_root, 'src/styles/variables.styl')

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b(?!\{)/g
const FUNCTIONAL = /\b(?:rgba?|hsla?)\(\s*\d/g
// Named colours in a declaration value. Not after `$`, `-`, `.` or a word
// character, so a variable, a custom property or a class that names a colour
// is not counted.
const NAMED =
  /(?<![$\w.-])(?:white|black|red|green|blue|yellow|orange|purple|pink|gr[ae]y|silver|navy|maroon|teal|olive|lime|aqua|fuchsia)(?![\w-])/g
const DECLARATION = /^\s*[a-z-]+:?\s+(.*)$/
const LEAK = /:[^;{}]*\$\s*[a-z_]+/gi

const list_stylesheets = (dir) => {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full_path = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...list_stylesheets(full_path))
    else if (entry.name.endsWith('.styl')) found.push(full_path)
  }
  return found
}

const find_literals = (source) => {
  const found = []
  source.split('\n').forEach((raw, index) => {
    const line = raw.replace(/\/\/.*$/, '')
    const declaration = line.match(DECLARATION)
    const named = declaration ? declaration[1].match(NAMED) || [] : []
    const literals = [
      ...(line.match(HEX) || []),
      ...(line.match(FUNCTIONAL) || []),
      ...named
    ]
    if (literals.length) found.push(`${index + 1}: ${raw.trim()}`)
  })
  return found
}

const main = () => {
  const failures = []
  for (const file of list_stylesheets(path.join(repo_root, 'src'))) {
    const relative = path.relative(repo_root, file)
    const source = fs.readFileSync(file, 'utf8')

    if (file !== PALETTE_FILE) {
      for (const hit of find_literals(source)) {
        failures.push(
          `${relative}:${hit}  (colour literal outside the palette)`
        )
      }
    }

    let css
    try {
      css = stylus(source)
        .set('filename', file)
        .set('compress', true)
        .use(nib())
        .import('nib')
        .import(PALETTE_FILE)
        .render()
    } catch (error) {
      failures.push(`${relative}: ${error.message.split('\n')[0]}`)
      continue
    }
    for (const leak of css.match(LEAK) || []) {
      failures.push(
        `${relative}: undeclared variable in "${leak.slice(0, 80)}"`
      )
    }
  }

  if (failures.length) {
    console.error(failures.join('\n'))
    console.error(`\n${failures.length} colour check failure(s)`)
    process.exit(1)
  }
  console.log('colour check: every stylesheet colour comes from the palette')
}

if (isMain(import.meta.url)) {
  main()
}

import fs from 'fs'
import readline from 'readline'

// Yields each record of the given ndjson files in order, a line at a time, so
// a day file of a busy wave (around a gigabyte) never sits in memory as one
// string.
export async function* read_ndjson_files(file_paths) {
  for (const file_path of file_paths) {
    const lines = readline.createInterface({
      input: fs.createReadStream(file_path, 'utf8'),
      crlfDelay: Infinity
    })
    for await (const line of lines) {
      if (line) yield JSON.parse(line)
    }
  }
}

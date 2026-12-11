export function shortenHomePath(filePath: string): string {
  return filePath
    .replace(/^\/(?:Users|home)\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
}

export function fileBasename(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath
}

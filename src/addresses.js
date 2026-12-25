/** Display a Lipi address without changing the separate repo and path/target fields. */
export function qualify(repo, address) {
  if (typeof address !== 'string' || !address) return ''
  return typeof repo === 'string' && repo && !address.startsWith(`${repo}::`)
    ? `${repo}::${address}` : address
}

import { join } from 'node:path'

/**
 * Set the approved Dock icon at startup, independently of the appearance setting.
 * @param resources Directory containing the packaged Dock icon.
 * @param createImage Native image loader.
 * @param dock Dock icon setter.
 */
export function setMacDockIcon<Image extends { isEmpty(): boolean }>(
  resources: string,
  createImage: (path: string) => Image,
  dock: { setIcon(icon: Image): void },
): void {
  const icon = createImage(join(resources, 'dock-dark.png'))
  if (icon.isEmpty()) throw new Error('Desktop Dock icon asset is missing')
  dock.setIcon(icon)
}

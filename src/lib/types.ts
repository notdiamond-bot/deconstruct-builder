import type * as THREE from 'three'

/** What the 3D stage shows: a scene graph, a clock to pose it by, and a frame box. */
export interface MomentScene {
  root: THREE.Group
  /** Seconds a scripted animation runs before it loops (0 for clip-driven scenes). */
  duration: number
  /** Pose the scene at time t (seconds). */
  pose(t: number): void
  /** Box around the moment itself (not the court), for framing the camera. */
  focus(): THREE.Box3
  video: HTMLVideoElement | null
  dispose(): void
}

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Boxes, Focus, LoaderCircle } from 'lucide-react'
import type { GcodePreview } from '../../../shared/types'

interface GcodeViewer3DProps {
  preview: GcodePreview | null
  layerIndex: number
  onAvailableLayers?: (layers: GcodePreview['layers']) => void
}

export function GcodeViewer3D({ preview, layerIndex }: GcodeViewer3DProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const linesRef = useRef<THREE.LineSegments | null>(null)
  const geometryRef = useRef<THREE.BufferGeometry | null>(null)
  const viewBoundsRef = useRef<GcodePreview['bounds'] | null>(null)
  const fitRef = useRef<() => void>(() => {})
  const renderRef = useRef<() => void>(() => {})
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const scene = new THREE.Scene()
    sceneRef.current = scene
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setClearColor(0x000000, 0)
    container.appendChild(renderer.domElement)
    renderer.domElement.className = 'viewer-canvas'
    rendererRef.current = renderer
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 8000)
    camera.up.set(0, 0, 1)
    camera.position.set(330, -330, 300)
    cameraRef.current = camera
    scene.add(new THREE.HemisphereLight(0xffffff, 0xe1eafa, 2.2))
    const dir = new THREE.DirectionalLight(0xffffff, 1.3)
    dir.position.set(200, -150, 300)
    scene.add(dir)

    const plate = new THREE.Mesh(new THREE.PlaneGeometry(256, 256), new THREE.MeshStandardMaterial({ color: 0xf7faff, roughness: 0.96 }))
    plate.position.set(128, 128, -0.03)
    scene.add(plate)
    const grid = new THREE.GridHelper(256, 32, 0xb8cbe5, 0xdbe6f4)
    grid.rotation.x = Math.PI / 2
    grid.position.set(128, 128, 0)
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.55
    scene.add(grid)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false
    controls.target.set(128, 128, 30)
    controls.minDistance = 15
    controls.maxDistance = 2000
    controlsRef.current = controls

    const render = (): void => renderer.render(scene, camera)
    renderRef.current = render
    controls.addEventListener('change', render)
    render()

    const resize = (): void => {
      const w = container.clientWidth, h = container.clientHeight
      if (w <= 0 || h <= 0) return
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    resize()

    fitRef.current = () => {
      const bounds = viewBoundsRef.current
      if (!bounds) return
      const center = new THREE.Vector3((bounds.min.x + bounds.max.x) / 2, (bounds.min.y + bounds.max.y) / 2, (bounds.min.z + bounds.max.z) / 2)
      const size = new THREE.Vector3(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z)
      const max = Math.max(size.x, size.y, size.z, 10)
      controls.target.copy(center)
      camera.position.set(center.x + max * 1.25, center.y - max * 1.55, center.z + max * 1.25)
      camera.near = Math.max(0.1, max / 1000)
      camera.far = max * 40 + 4000
      camera.updateProjectionMatrix()
      controls.minDistance = max * 0.3
      controls.maxDistance = max * 20
      controls.update()
      render()
    }

    return () => {
      observer.disconnect()
      controls.removeEventListener('change', render)
      controls.dispose()
      if (linesRef.current) {
        scene.remove(linesRef.current)
        geometryRef.current?.dispose()
        ;(linesRef.current.material as THREE.Material).dispose()
      }
      plate.geometry.dispose()
      ;(plate.material as THREE.Material).dispose()
      grid.geometry.dispose()
      if (Array.isArray(grid.material)) grid.material.forEach((m) => m.dispose())
      else grid.material.dispose()
      renderer.dispose()
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement)
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    if (!preview) {
      if (linesRef.current) {
        scene.remove(linesRef.current)
        geometryRef.current?.dispose()
        geometryRef.current = null
        linesRef.current = null
      }
      return
    }
    setLoading(true)
    if (linesRef.current) {
      scene.remove(linesRef.current)
      geometryRef.current?.dispose()
      ;(linesRef.current.material as THREE.Material).dispose()
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(preview.positions), 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(preview.colors), 3))
    const material = new THREE.LineBasicMaterial({ vertexColors: true, transparent: false })
    const lines = new THREE.LineSegments(geometry, material)
    lines.frustumCulled = false
    scene.add(lines)
    linesRef.current = lines
    geometryRef.current = geometry
    viewBoundsRef.current = preview.bounds
    const lastLayer = preview.layers[preview.layers.length - 1]
    geometry.setDrawRange(0, lastLayer?.vertexCount ?? 0)
    fitRef.current()
    renderRef.current()
    setLoading(false)
  }, [preview])

  useEffect(() => {
    const geometry = geometryRef.current
    if (!geometry || !preview) return
    const layer = preview.layers[layerIndex]
    geometry.setDrawRange(0, layer?.vertexCount ?? 0)
    renderRef.current()
  }, [layerIndex, preview])

  return (
    <div className="gcode-viewer3d">
      <div className="viewer-canvas-wrap" ref={containerRef}>
        {!preview && <div className="viewer-empty"><span className="viewer-empty-icon"><Boxes size={28} /></span><span>Нет данных G-code</span></div>}
        {loading && <div className="viewer-loader"><LoaderCircle size={24} className="spin" /> <span>Строю траектории…</span></div>}
      </div>
      <div className="viewer-toolbar gcode-toolbar">
        <button title="Приблизить" onClick={() => fitRef.current()}><Focus size={17} /></button>
        <span className="viewer-axis-hint">траектории: периметры · заполнение · поддержки</span>
      </div>
    </div>
  )
}

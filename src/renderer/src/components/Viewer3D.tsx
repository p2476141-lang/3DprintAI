import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Box, Cuboid, Focus, LoaderCircle, Maximize2, Move } from 'lucide-react'

export interface PlatePreviewModel {
  modelId: string
  versionId?: string
  x: number
  y: number
  rotation: 0 | 90
}

interface Viewer3DProps {
  modelId?: string
  versionId?: string
  color?: string
  /** Palette per extruder for multicolour preview (index = extruder - 1). Overrides the saved palette. */
  palette?: string[]
  compact?: boolean
  className?: string
  onExpand?: () => void
  emptyLabel?: string
  /** When set, the viewer renders a whole plate instead of one model. */
  plateModels?: PlatePreviewModel[]
  bedWidth?: number
  bedDepth?: number
  /** When set, the user can drag the model over the bed; receives the delta in mm. */
  onMove?: (delta: { x: number; y: number }) => void
}

export function Viewer3D({ modelId, versionId, color = '#2f7ef7', palette, compact = false, className = '', onExpand, emptyLabel = 'Модель ещё не загружена', plateModels, bedWidth = 256, bedDepth = 256, onMove }: Viewer3DProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const modelRef = useRef<THREE.Mesh | null>(null)
  const plateGroupRef = useRef<THREE.Group | null>(null)
  const plateBedRef = useRef<{ plate: THREE.Mesh; grid: THREE.GridHelper; border: THREE.Line } | null>(null)
  const fitRef = useRef<() => void>(() => {})
  const renderRef = useRef<() => void>(() => {})
  const [loading, setLoading] = useState(Boolean(modelId))
  const [error, setError] = useState<string | null>(null)
  const [wireframe, setWireframe] = useState(false)
  const [moveMode, setMoveMode] = useState(false)
  const moveModeRef = useRef(false)
  const onMoveRef = useRef<Viewer3DProps['onMove']>(undefined)

  useEffect(() => { onMoveRef.current = onMove }, [onMove])
  useEffect(() => {
    moveModeRef.current = moveMode
    const canvas = rendererRef.current?.domElement
    if (canvas) canvas.style.cursor = moveMode ? 'grab' : ''
  }, [moveMode])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const scene = new THREE.Scene()
    sceneRef.current = scene
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, compact ? 1.5 : 2))
    renderer.setClearColor(0x000000, 0)
    renderer.shadowMap.enabled = !compact
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.domElement.className = 'viewer-canvas'
    container.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 6000)
    camera.up.set(0, 0, 1)
    camera.position.set(180, -190, 170)
    cameraRef.current = camera
    scene.add(camera)

    const hemi = new THREE.HemisphereLight(0xffffff, 0xd7e1f3, 2.2)
    scene.add(hemi)
    const key = new THREE.DirectionalLight(0xffffff, 2.5)
    key.position.set(120, -140, 250)
    key.castShadow = !compact
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.camera.left = -220
    key.shadow.camera.right = 220
    key.shadow.camera.top = 220
    key.shadow.camera.bottom = -220
    key.shadow.camera.near = 1
    key.shadow.camera.far = 800
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xb9d4ff, 0.7)
    fill.position.set(-200, 120, 80)
    scene.add(fill)

    const plateGeometry = new THREE.PlaneGeometry(bedWidth, bedDepth)
    const plateMaterial = new THREE.MeshStandardMaterial({
      map: makePlateTexture(),
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0
    })
    const plate = new THREE.Mesh(plateGeometry, plateMaterial)
    plate.position.set(bedWidth / 2, bedDepth / 2, -0.12)
    plate.receiveShadow = true
    scene.add(plate)

    const grid = new THREE.GridHelper(Math.max(bedWidth, bedDepth), 32, 0xb6c9e4, 0xdbe6f4)
    grid.rotation.x = Math.PI / 2
    grid.position.set(bedWidth / 2, bedDepth / 2, 0.01)
    grid.scale.set(bedWidth / Math.max(bedWidth, bedDepth), bedDepth / Math.max(bedWidth, bedDepth), 1)
    ;(grid.material as THREE.Material).transparent = true
    ;(grid.material as THREE.Material).opacity = 0.55
    scene.add(grid)

    const borderPoints = [
      new THREE.Vector3(0, 0, 0.03), new THREE.Vector3(bedWidth, 0, 0.03),
      new THREE.Vector3(bedWidth, bedDepth, 0.03), new THREE.Vector3(0, bedDepth, 0.03),
      new THREE.Vector3(0, 0, 0.03)
    ]
    const border = new THREE.Line(new THREE.BufferGeometry().setFromPoints(borderPoints), new THREE.LineBasicMaterial({ color: 0x9fb8d8, transparent: true, opacity: 0.65 }))
    scene.add(border)
    plateBedRef.current = { plate, grid, border }

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false
    controls.target.set(bedWidth / 2, bedDepth / 2, 40)
    controls.minDistance = 15
    controls.maxDistance = 1600
    controls.zoomSpeed = 0.75
    controls.panSpeed = 0.6
    controlsRef.current = controls

    // Drag the model across the bed in "move" mode (Models view only: onMove is set).
    const raycaster = new THREE.Raycaster()
    const pointerNdc = new THREE.Vector2()
    const bedPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)
    const pointerOnBed = (event: PointerEvent): THREE.Vector3 | null => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointerNdc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1)
      raycaster.setFromCamera(pointerNdc, camera)
      const hit = new THREE.Vector3()
      return raycaster.ray.intersectPlane(bedPlane, hit) ? hit : null
    }
    let drag: { start: THREE.Vector3; origin: THREE.Vector3; mesh: THREE.Mesh; box: THREE.Box3 } | null = null
    const onPointerDown = (event: PointerEvent): void => {
      if (!moveModeRef.current || event.button !== 0) return
      const mesh = modelRef.current
      if (!mesh || !mesh.geometry.boundingBox) return
      const rect = renderer.domElement.getBoundingClientRect()
      pointerNdc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1)
      raycaster.setFromCamera(pointerNdc, camera)
      if (raycaster.intersectObject(mesh, false).length === 0) return
      const point = pointerOnBed(event)
      if (!point) return
      drag = { start: point.clone(), origin: mesh.position.clone(), mesh, box: mesh.geometry.boundingBox.clone() }
      controls.enabled = false
      renderer.domElement.style.cursor = 'grabbing'
      try { renderer.domElement.setPointerCapture(event.pointerId) } catch { /* optional */ }
      event.stopPropagation()
      event.preventDefault()
    }
    const onPointerMove = (event: PointerEvent): void => {
      if (!drag) return
      const point = pointerOnBed(event)
      if (!point) return
      let dx = point.x - drag.start.x
      let dy = point.y - drag.start.y
      // Keep the whole model on the bed.
      dx = Math.max(-(drag.box.min.x + drag.origin.x), Math.min(bedWidth - (drag.box.max.x + drag.origin.x), dx))
      dy = Math.max(-(drag.box.min.y + drag.origin.y), Math.min(bedDepth - (drag.box.max.y + drag.origin.y), dy))
      drag.mesh.position.set(drag.origin.x + dx, drag.origin.y + dy, drag.origin.z)
      render()
      event.stopPropagation()
    }
    const onPointerUp = (event: PointerEvent): void => {
      if (!drag) return
      const current = drag
      drag = null
      controls.enabled = true
      renderer.domElement.style.cursor = moveModeRef.current ? 'grab' : ''
      const dx = current.mesh.position.x - current.origin.x
      const dy = current.mesh.position.y - current.origin.y
      if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
        setMoveMode(false)
        onMoveRef.current?.({ x: dx, y: dy })
      } else {
        current.mesh.position.copy(current.origin)
      }
      render()
      event.stopPropagation()
    }
    container.addEventListener('pointerdown', onPointerDown, true)
    container.addEventListener('pointermove', onPointerMove, true)
    container.addEventListener('pointerup', onPointerUp, true)
    container.addEventListener('pointercancel', onPointerUp, true)

    const render = (): void => renderer.render(scene, camera)
    renderRef.current = render
    controls.addEventListener('change', render)
    render()

    const resize = (): void => {
      const width = container.clientWidth
      const height = container.clientHeight
      if (width <= 0 || height <= 0) return
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    resize()

    fitRef.current = () => {
      const group = plateGroupRef.current
      const mesh = modelRef.current
      const target = group ?? mesh
      if (!target) {
        camera.position.set(bedWidth * 0.7, -bedDepth * 0.75, Math.max(bedWidth, bedDepth) * 0.66)
        controls.target.set(bedWidth / 2, bedDepth / 2, 40)
        controls.update()
        return
      }
      const box = new THREE.Box3().setFromObject(target)
      if (box.isEmpty()) return
      const center = box.getCenter(new THREE.Vector3())
      const size = box.getSize(new THREE.Vector3())
      const maxSize = Math.max(size.x, size.y, size.z, 8)
      controls.target.copy(center)
      camera.position.set(center.x + maxSize * 1.25, center.y - maxSize * 1.55, center.z + maxSize * 1.15)
      camera.near = Math.max(0.1, maxSize / 1000)
      camera.far = maxSize * 30 + 3000
      camera.updateProjectionMatrix()
      controls.minDistance = maxSize * 0.35
      controls.maxDistance = maxSize * 12
      controls.update()
      render()
    }

    return () => {
      observer.disconnect()
      container.removeEventListener('pointerdown', onPointerDown, true)
      container.removeEventListener('pointermove', onPointerMove, true)
      container.removeEventListener('pointerup', onPointerUp, true)
      container.removeEventListener('pointercancel', onPointerUp, true)
      controls.removeEventListener('change', render)
      controls.dispose()
      renderer.dispose()
      plateGeometry.dispose()
      plateMaterial.map?.dispose()
      plateMaterial.dispose()
      grid.geometry.dispose()
      if (Array.isArray(grid.material)) grid.material.forEach((m) => m.dispose())
      else grid.material.dispose()
      border.geometry.dispose()
      ;(border.material as THREE.Material).dispose()
      if (modelRef.current) {
        modelRef.current.geometry.dispose()
        ;(modelRef.current.material as THREE.Material).dispose()
      }
      if (plateGroupRef.current) {
        for (const child of plateGroupRef.current.children) {
          if (child instanceof THREE.Mesh) {
            child.geometry.dispose()
            ;(child.material as THREE.Material).dispose()
          }
        }
        scene.remove(plateGroupRef.current)
        plateGroupRef.current = null
      }
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement)
      sceneRef.current = null
      rendererRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      modelRef.current = null
    }
  }, [compact])

  useEffect(() => {
    let canceled = false
    const scene = sceneRef.current
    if (!scene) return
    if (!modelId && !plateModels?.length) {
      if (modelRef.current) {
        scene.remove(modelRef.current)
        modelRef.current.geometry.dispose()
        modelRef.current = null
      }
      if (plateGroupRef.current) {
        for (const child of plateGroupRef.current.children) {
          if (child instanceof THREE.Mesh) {
            child.geometry.dispose()
            ;(child.material as THREE.Material).dispose()
          }
        }
        scene.remove(plateGroupRef.current)
        plateGroupRef.current = null
      }
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    const clearPlate = (): void => {
      const group = plateGroupRef.current
      if (!group) return
      for (const child of group.children) {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose()
          ;(child.material as THREE.Material).dispose()
        }
      }
      sceneRef.current?.remove(group)
      plateGroupRef.current = null
    }
    if (plateModels?.length) {
      if (modelRef.current) {
        sceneRef.current?.remove(modelRef.current)
        modelRef.current.geometry.dispose()
        modelRef.current = null
      }
      void Promise.all(plateModels.map(async (item) => ({
        item,
        payload: await window.api.getGeometry(item.modelId, item.versionId)
      }))).then((entries) => {
        if (canceled || !sceneRef.current) return
        clearPlate()
        const group = new THREE.Group()
        for (const { item, payload } of entries) {
          const geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(payload.positions), 3))
          geometry.computeVertexNormals()
          const material = new THREE.MeshPhysicalMaterial({
            color: new THREE.Color(color),
            roughness: 0.42,
            metalness: 0.04,
            clearcoat: 0.25,
            clearcoatRoughness: 0.55,
            side: THREE.DoubleSide
          })
          const mesh = new THREE.Mesh(geometry, material)
          mesh.castShadow = !compact
          mesh.frustumCulled = false
          geometry.computeBoundingBox()
          const bounds = geometry.boundingBox
          if (bounds) {
            const minX = bounds.min.x
            const minY = bounds.min.y
            const maxY = bounds.max.y
            const minZ = bounds.min.z
            if (item.rotation === 90) {
              // Rotate +90° around Z: (x, y) -> (-y, x). Shift the rotated
              // bounding box so its minimum lands exactly on the placement.
              mesh.rotation.z = Math.PI / 2
              mesh.position.set(item.x + maxY, item.y - minX, -minZ)
            } else {
              mesh.position.set(item.x - minX, item.y - minY, -minZ)
            }
          }
          group.add(mesh)
        }
        sceneRef.current.add(group)
        plateGroupRef.current = group
        fitRef.current()
        setLoading(false)
      }).catch((reason) => {
        if (!canceled) {
          setError(reason instanceof Error ? reason.message : String(reason))
          setLoading(false)
        }
      })
      return () => { canceled = true }
    }
    window.api.getGeometry(modelId!, versionId).then((payload) => {
      if (canceled || !sceneRef.current) return
      if (modelRef.current) {
        sceneRef.current.remove(modelRef.current)
        modelRef.current.geometry.dispose()
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(payload.positions), 3))
      const paletteColors = palette && palette.length > 0 ? palette : (payload.extruderColors ?? [])
      const extruders = payload.triangleExtruders ? new Uint8Array(payload.triangleExtruders) : null
      const colored = Boolean(extruders && extruders.length === payload.triangleCount && paletteColors.length > 0)
      if (colored && extruders) {
        const colorData = new Float32Array(payload.triangleCount * 9)
        for (let triangle = 0; triangle < payload.triangleCount; triangle += 1) {
          const hex = paletteColors[Math.max(0, (extruders[triangle] || 1) - 1)] ?? paletteColors[0]
          const tint = new THREE.Color(hex)
          for (let vertex = 0; vertex < 3; vertex += 1) {
            const at = (triangle * 3 + vertex) * 3
            colorData[at] = tint.r
            colorData[at + 1] = tint.g
            colorData[at + 2] = tint.b
          }
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colorData, 3))
      }
      geometry.computeVertexNormals()
      geometry.computeBoundingBox()
      const material = new THREE.MeshPhysicalMaterial({
        color: colored ? new THREE.Color('#ffffff') : new THREE.Color(color),
        vertexColors: colored,
        roughness: 0.42,
        metalness: 0.04,
        clearcoat: 0.25,
        clearcoatRoughness: 0.55,
        side: THREE.DoubleSide
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = !compact
      mesh.receiveShadow = false
      mesh.frustumCulled = false
      sceneRef.current.add(mesh)
      modelRef.current = mesh
      fitRef.current()
      setLoading(false)
    }).catch((reason) => {
      if (!canceled) {
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      }
    })
    return () => { canceled = true }
  }, [modelId, versionId, compact, JSON.stringify(plateModels ?? []), color, palette?.join(',') ?? ''])

  useEffect(() => {
    const group = plateGroupRef.current
    if (group) {
      for (const child of group.children) {
        const material = child instanceof THREE.Mesh ? child.material as THREE.MeshPhysicalMaterial : null
        if (material) {
          material.color = new THREE.Color(color)
          material.needsUpdate = true
        }
      }
      renderRef.current()
      return
    }
    const mesh = modelRef.current
    if (!mesh) return
    const material = mesh.material as THREE.MeshPhysicalMaterial
    material.color = material.vertexColors ? new THREE.Color('#ffffff') : new THREE.Color(color)
    material.wireframe = wireframe
    material.needsUpdate = true
    renderRef.current()
  }, [color, wireframe])

  return (
    <div className={`viewer3d ${compact ? 'compact' : ''} ${className}`}>
      <div className="viewer-canvas-wrap" ref={containerRef}>
        {!modelId && !plateModels?.length && (
          <div className="viewer-empty">
            <span className="viewer-empty-icon"><Box size={28} /></span>
            <span>{emptyLabel}</span>
          </div>
        )}
        {loading && <div className="viewer-loader"><LoaderCircle size={25} className="spin" /> <span>Загружаю геометрию…</span></div>}
        {error && <div className="viewer-error">{error}</div>}
      </div>
      {!compact && (
        <div className="viewer-toolbar">
          <button className={wireframe ? 'active' : ''} title="Каркас" onClick={() => setWireframe((v) => !v)}><Cuboid size={17} /></button>
          <button title="Приблизить" onClick={() => fitRef.current()}><Focus size={17} /></button>
          {onMove && (
            <button className={moveMode ? 'active' : ''} title="Переместить по столу: потяните модель мышью" onClick={() => setMoveMode((v) => !v)}><Move size={16} /></button>
          )}
          <span className="viewer-toolbar-divider" />
          {onExpand && <button title="На весь экран" onClick={onExpand}><Maximize2 size={16} /></button>}
          <span className="viewer-axis-hint">{moveMode ? 'Тяните модель мышью по столу' : 'ЛКМ — вращать · колесо — масштаб'}</span>
        </div>
      )}
    </div>
  )
}

function makePlateTexture(): THREE.CanvasTexture {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#f8fbff'
  ctx.fillRect(0, 0, size, size)
  const cell = 32
  for (let y = 0; y < size / cell; y++) {
    for (let x = 0; x < size / cell; x++) {
      if ((x + y) % 2 === 0) {
        ctx.fillStyle = 'rgba(219, 231, 247, 0.33)'
        ctx.fillRect(x * cell, y * cell, cell, cell)
      }
    }
  }
  ctx.strokeStyle = 'rgba(181, 201, 227, 0.3)'
  ctx.lineWidth = 1
  for (let i = 0; i <= size; i += cell) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

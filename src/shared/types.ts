export type Vec3 = { x: number; y: number; z: number }

export type MeshIssueCode =
  | 'non_manifold_edges'
  | 'open_boundary'
  | 'degenerate_triangles'
  | 'multiple_shells'
  | 'overhang'
  | 'negative_volume'
  | 'too_large'
  | 'empty_mesh'

export interface MeshIssue {
  code: MeshIssueCode
  severity: 'error' | 'warning' | 'info'
  title: string
  description: string
  repairable: boolean
}

export interface MeshAnalysis {
  analyzedAt: string
  triangleCount: number
  vertexCount: number
  dimensions: Vec3
  volumeMm3: number
  surfaceAreaMm2: number
  watertight: boolean
  boundaryEdges: number
  nonManifoldEdges: number
  degenerateTriangles: number
  shells: number
  overhangPercent: number
  overhangAreaMm2: number
  footprintMm2: number
  printabilityScore: number
  issues: MeshIssue[]
  limitations: string[]
}

export interface ModelMaterialInfo {
  maxExtruder: number
  colors: string[]
  objects: Array<{ name: string; extruder: number }>
}

export interface EmbeddedModelSettings {
  printerModel: string
  buildVolume: Vec3
  nozzleDiameter: number
  /** Author's geometry-related print settings from project_settings.config. */
  profile?: Partial<PrintSettings>
  /** Filament type the embedded profile was designed for (PLA, PETG, …). */
  filamentType?: string
}

export interface ModelVersion {
  id: string
  version: number
  label: string
  createdAt: string
  /** Path relative to the project folder. */
  meshPath: string
  /** Path relative to the project folder. */
  stlPath: string
  /** Path relative to the project folder. */
  sourcePath: string
  sha256: string
  analysis: MeshAnalysis
  /** Present only for 3MF files that already contain per-object extruder assignments. */
  materials?: ModelMaterialInfo
  /** 1-based extruder per triangle (aligned with mesh.f32) for the original multicolour 3MF. */
  triangleExtruders?: number[]
  /** Present when the 3MF carries a complete Orca project settings block. */
  embeddedSettings?: EmbeddedModelSettings
}

export interface ModelRecord {
  id: string
  name: string
  format: 'stl' | '3mf'
  createdAt: string
  versions: ModelVersion[]
  activeVersionId: string
  /** Parts produced from the same Cut plan keep this link. */
  partsGroupId?: string
  sourceModelId?: string
  partIndex?: number
}

export type CutConnection = 'flat' | 'pins' | 'dovetail' | 'snap' | 'manual'
export type CutPlanStatus = 'proposed' | 'handoff' | 'imported' | 'failed' | 'not_needed'

export interface CutPlane {
  axis: 'x' | 'y' | 'z'
  positionMm: number
}

export interface CutPartCheck {
  modelId: string
  name: string
  dimensions: Vec3
  volumeMm3: number
  triangleCount: number
  watertightRaw: boolean
  watertightWelded: boolean
  boundaryEdgesWelded: number
  fitsPrinter: boolean
  warnings: string[]
}

export interface CutValidation {
  originalVolumeMm3: number
  partsVolumeMm3: number
  volumeDeltaPercent: number
  partsCount: number
  allPartsFit: boolean
  allPartsClosedAfterWeld: boolean
  checks: CutPartCheck[]
  warnings: string[]
  checkedAt: string
  connection: CutConnection
  connectionVerified: boolean
  connectionNote: string
}

export interface CutPlanRequest {
  modelId?: string
  parts?: number
  axis?: 'x' | 'y' | 'z'
  connection?: CutConnection
  force?: boolean
}

export interface CutHandoffResult {
  project: ProjectState
  plan: CutPlan
  handoffSourcePath: string
  handoffDir: string
  opened: boolean
  message: string
}

export interface CutImportResult {
  project: ProjectState
  plan: CutPlan
  validation: CutValidation
  importedParts: number
}

export interface CutPlan {
  id: string
  sourceModelId: string
  sourceVersionId: string
  sourceName: string
  createdAt: string
  updatedAt: string
  requestedParts: number | null
  partsCount: number
  planes: CutPlane[]
  connection: CutConnection
  connectionReason: string
  confidence: 'high' | 'medium' | 'low'
  needsHandoff: boolean
  handoffDir?: string
  handoffSourcePath?: string
  resultPath?: string
  partsModelIds: string[]
  status: CutPlanStatus
  expectedVolumeMm3: number
  estimatedContactAreaMm2: number | null
  instructions: string[]
  validation?: CutValidation
}

export interface PrinterInfo {
  id: string
  name: string
  vendor: string
  buildVolume: Vec3
  nozzleDiameter: number
  extruderType?: 'direct' | 'bowden'
  maxSpeedMmS: number
  maxNozzleTemp: number
  image: string
  profileName: string
  profileReady: boolean
  profileNote?: string
}

export interface MaterialInfo {
  id: string
  name: string
  type: string
  color: string
  colorName: string
  densityGPerCm3: number
  nozzleMin: number
  nozzleMax: number
  bedTemp: number
  profileName: string
  profileReady: boolean
  profileNote?: string
  manufacturer?: string
  brand?: string
  source?: 'installed' | 'preset' | 'custom'
  profileSource?: string
  nozzleRecommended?: number
  bedTempMin?: number
  bedTempMax?: number
  maxVolumetricSpeed?: number
  fanMin?: number
  fanMax?: number
  chamberTemp?: number
  dryingTemperatureC?: number
  dryingHours?: number
  enclosureRecommended?: boolean
  notes?: string
  dataSource?: string
  baseProfileName?: string
  compatiblePrinters?: string[]
  filamentId?: string | null
}

export interface MaterialInput {
  name: string
  manufacturer: string
  brand: string
  type: string
  color: string
  colorName: string
  densityGPerCm3: number
  nozzleMin: number
  nozzleRecommended: number
  nozzleMax: number
  bedTemp: number
  bedTempMin?: number
  bedTempMax?: number
  maxVolumetricSpeed?: number
  fanMin?: number
  fanMax?: number
  chamberTemp?: number
  dryingTemperatureC?: number
  dryingHours?: number
  enclosureRecommended?: boolean
  notes?: string
}

export type DeviceSource = 'profile' | 'auto' | 'manual' | 'usb'

export interface PrinterSlot {
  id: string
  index: number
  label: string
  materialId: string | null
  type: string | null
  color: string | null
  colorName: string | null
  remainingPercent: number | null
  status: 'loaded' | 'empty' | 'unknown'
  source: 'ams' | 'external' | 'manual'
  rawCode?: string | null
}
export type DeviceConnectionState = 'offline' | 'connecting' | 'online' | 'auth_required' | 'error' | 'unsupported'
export type TelemetryFreshness = 'live' | 'stale' | 'never'

export interface DeviceFilament {
  id: string
  slot: string
  type: string | null
  name: string | null
  color: string | null
  colorName: string | null
  nozzleMin: number | null
  nozzleMax: number | null
  remainingPercent: number | null
  source: 'printer' | 'ams' | 'rfid' | 'profile' | 'manual'
  rawCode?: string | null
}

export interface PrinterTelemetry {
  receivedAt: string
  freshness: TelemetryFreshness
  gcodeState: string | null
  progress: number | null
  nozzleTemp: number | null
  nozzleTarget: number | null
  bedTemp: number | null
  bedTarget: number | null
  remainingSeconds: number | null
  layer: number | null
  totalLayers: number | null
  jobName: string | null
  jobFile: string | null
  wifiSignal: string | null
  errors: string[]
  hmsCodes: string[]
  /** AMS filament backup: auto-switch to another spool with the same filament. */
  autoSwitchFilament?: boolean | null
}

export interface DeviceCapabilities {
  mqtt: boolean
  ftps: boolean
  camera: boolean
  ams: boolean
  status: boolean
  jobControl: boolean
  notes: string[]
}

export interface PrinterDevice {
  id: string
  name: string
  profileId: string | null
  manufacturer: string
  model: string
  serial: string | null
  host: string | null
  source: DeviceSource
  connection: DeviceConnectionState
  connectionMessage: string | null
  hasAccessCode: boolean
  capabilities: DeviceCapabilities
  telemetry: PrinterTelemetry | null
  filaments: DeviceFilament[]
  slots: PrinterSlot[]
  virtual?: boolean
  amsType?: 'ams_lite' | 'ams' | null
  defaultMaterialId: string | null
  materialSource: 'auto' | 'manual' | 'profile' | null
  nozzleDiameter: number
  settings: PrintSettings
  lastSeenAt: string | null
}

export interface DiscoveredDevice {
  candidateId: string
  manufacturer: string
  model: string
  modelCode: string | null
  serial: string | null
  host: string | null
  name: string | null
  source: 'ssdp' | 'usb'
  profileId: string | null
  alreadyAdded: boolean
  requiresAccessCode: boolean
  notes: string[]
}

export interface DeviceDiscoveryResult {
  status: string
  scannedAt: string
  devices: DiscoveredDevice[]
  limitations: string[]
  interfaces?: string[]
}

export type SupportMode = 'off' | 'tree' | 'normal'

export interface PrintSettings {
  layerHeight: number
  nozzleDiameter?: number
  extruderType?: 'direct' | 'bowden'
  initialLayerHeight?: number
  infillPercent: number
  walls: number
  supports: SupportMode
  speedMmS: number
  speedMode?: 'auto' | 'manual'
  brimWidth: number
  plateType: 'Textured PEI Plate' | 'Cool Plate' | 'Engineering Plate'
  topLayers?: number
  bottomLayers?: number
  lineWidth?: number
  infillPattern?: string
  supportPlacement?: 'auto' | 'buildplate' | 'everywhere'
  supportAngle?: number
  supportTopZDistance?: number
  supportBottomZDistance?: number
  supportInterfaceLayers?: number
  supportInterfaceSpacing?: number
  supportInterfacePattern?: 'auto' | 'rectilinear' | 'concentric' | 'rectilinear_interlaced' | 'grid' | 'spiralinset'
  supportIroning?: boolean
  supportObjectXyDistance?: number
  supportBasePatternSpacing?: number
  /** Multicolour purge volumes per filament pair (mm³), flattened n×n row-major. */
  flushVolumesMatrix?: number[]
  /** Multicolour purge multiplier, 0..3. */
  flushMultiplier?: number
  bridgeSpeed?: number
  bridgeFlow?: number
  printGcodeOnly?: boolean
  flowRatio?: number
  pressureAdvance?: number
  retractionLength?: number
  retractionSpeed?: number
  zHop?: number
  maxVolumetricSpeed?: number
  nozzleTemp?: number
  bedTemp?: number
  fanMin?: number
  fanMax?: number
  firstLayerFan?: number
  outerWallSpeed?: number
  innerWallSpeed?: number
  infillSpeed?: number
  supportSpeed?: number
  supportInterfaceSpeed?: number
  travelSpeed?: number
  initialLayerSpeed?: number
  acceleration?: number
  jerk?: number
  skirtLoops?: number
  raftLayers?: number
  brimGap?: number
  /** AMS slot index to print supports with (null/undefined — same filament as the model). */
  supportFilamentSlot?: number | null
}

export interface SettingsVerification {
  key: keyof PrintSettings
  requested: number | string | boolean | null
  actual: number | string | boolean | null
  applied: boolean
  note?: string
}

export interface SliceStats {
  timeSeconds: number | null
  weightGrams: number | null
  filamentMeters: number | null
  layerCount: number | null
  volumeCm3: number | null
  features: Record<string, { time: number; weight: number; volume: number }>
}

export interface GcodeIssue {
  code: string
  severity: 'error' | 'warning' | 'info'
  title: string
  description: string
}

export interface GcodeValidation {
  status: 'valid' | 'warning' | 'invalid'
  checkedAt: string
  issues: GcodeIssue[]
  facts: Record<string, string | number | boolean | null>
  smart?: GcodeSmartAnalysis
}

export interface GcodeSmartLayer {
  index: number
  z: number
  timeSeconds: number
  risk: 'ok' | 'cold' | 'hot'
}

export interface GcodeSmartAnalysis {
  score: number
  minLayerTime: number
  maxFlowMm3S: number
  bridgeMoves: number
  supportMoves: number
  coldLayers: number
  hotLayers: number
  layers: GcodeSmartLayer[]
  recommendations: string[]
}

export interface GcodeOptimizationResult {
  optimizedPath: string
  applied: boolean
  changedMoves: number
  changedLayers: number
  shortLayers: number
  flowClampedMoves: number
  before: GcodeSmartAnalysis | null
  after: GcodeSmartAnalysis | null
}

export interface PurgeMatrix {
  size: number
  volumes: number[][]
  totalMm3: number
}

export interface SliceRecord {
  id: string
  modelId: string
  versionId: string
  printerId: string
  deviceId?: string
  materialId: string
  materialColor?: string
  materialColors?: string[]
  /** Extruder numbers (1-based) that actually have triangles in the model. */
  usedExtruders?: number[]
  /** Manual colour→AMS slot mapping: slot index per materialColors entry. */
  amsMappingOverride?: number[]
  settings: PrintSettings
  status: 'completed' | 'failed'
  createdAt: string
  durationMs: number
  gcodePath?: string
  threeMfPath?: string
  statsPath?: string
  settingsPath?: string
  logPath?: string
  profileNotes?: string[]
  stats: SliceStats | null
  validation: GcodeValidation | null
  settingsVerification?: SettingsVerification[]
  purgeMatrix?: PurgeMatrix
  embeddedSettings?: boolean
  speedPlan?: { strategy: 'quality' | 'balanced' | 'fast'; notes: string[]; sources?: Array<{ title: string; url: string }> }
  plateIndex?: number
  plateLabel?: string
  error?: string
}

export type PrintJobStatus = 'prepared' | 'uploaded' | 'starting' | 'printing' | 'completed' | 'failed' | 'cancelled' | 'attention'

export interface PrintJob {
  id: string
  projectId: string
  sliceId: string
  modelId: string
  modelName: string
  plateLabel?: string
  plateIndex?: number
  deviceId: string
  profileId: string | null
  deviceName: string
  amsSlotIndex?: number | null
  amsMapping?: number[] | null
  materialId: string
  materialColors?: string[]
  gcodePath: string
  gcodeSha256: string
  gcodeSizeBytes: number
  status: PrintJobStatus
  createdAt: string
  updatedAt: string
  remoteName: string | null
  uploadedAt: string | null
  startedAt: string | null
  completedAt: string | null
  error: string | null
  telemetryState: string | null
}

export interface JobDispatchResult {
  created: PrintJob[]
  uploaded: PrintJob[]
  skipped: Array<{ deviceId: string; deviceName: string; reason: string }>
  errors: Array<{ deviceId: string; deviceName: string; message: string }>
}

export interface ChatAttachment {
  id: string
  name: string
  kind: 'photo'
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  createdAt: string
  filePath: string
  thumbnailPath?: string
}

export interface VisionFinding {
  id: string
  title: string
  category: string
  visibleEvidence: string
  location: string | null
  confidence: 'low' | 'medium' | 'high'
  severity: 'info' | 'warning' | 'serious'
  probableCauses: string[]
  recommendations: string[]
  confirmed: boolean
  photoIndex: number | null
}

export interface VisionMaterialRecognition {
  present: boolean
  manufacturer: string | null
  materialType: string | null
  productLine: string | null
  color: string | null
  evidence: string | null
  confidence: 'low' | 'medium' | 'high'
  uncertainFields: string[]
}

export interface VisionReport {
  id: string
  analyzedAt: string
  provider: string
  model: string
  subject?: 'print' | 'equipment' | 'material' | 'unknown'
  equipmentNode?: string | null
  visibleCondition?: string[]
  summary: string
  findings: VisionFinding[]
  assumptions: string[]
  notVisible: string[]
  needs: string[]
  photoQuality: string
  materialRecognition: VisionMaterialRecognition | null
  modelComparison: {
    used: boolean
    summary: string | null
    notes: string[]
  }
  recommendations: string[]
  limitations: string[]
  additionalPhotos?: string[]
  photoIds: string[]
}

export type DefectKind = 'stringing' | 'warping' | 'layer_shift' | 'under_extrusion' | 'over_extrusion' | 'poor_bridging' | 'layer_adhesion' | 'unknown'

export interface DefectFixChange {
  key: keyof PrintSettings
  from: number | string | boolean | null | undefined
  to: number | string | boolean
  reason: string
}

export interface DefectCalibration {
  test: string
  reason: string
  url: string
}

export interface DefectFixPlan {
  kind: DefectKind
  label: string
  confidence: 'low' | 'medium' | 'high'
  changes: DefectFixChange[]
  patches: Partial<PrintSettings>
  calibration: DefectCalibration | null
  notes: string[]
}

export type ChatRole = 'user' | 'assistant'

export interface ToolStep {
  id: string
  name: string
  label: string
  status: 'running' | 'done' | 'error'
  detail?: string
  startedAt: string
  finishedAt?: string
  result?: string
}

export interface ChatMessage {
  id: string
  role: ChatRole
  text: string
  createdAt: string
  steps?: ToolStep[]
  kind?: 'text' | 'workflow'
  sliceId?: string
  modelId?: string
  error?: boolean
  attachments?: ChatAttachment[]
  visionReport?: VisionReport
  defectFix?: DefectFixPlan
  procedureInvite?: {
    deviceId: string
    procedureId: string
    title: string
    sourceUrl: string
  }
}

export type KnowledgeCategory = 'maintenance' | 'calibration' | 'defect' | 'material' | 'orca' | 'safety' | 'printer'

export interface KnowledgeSource {
  title: string
  url: string
  publisher: string
  official: boolean
  lastChecked: string
  revision?: string | null
}

export interface KnowledgeImage {
  path: string
  caption: string
  sourceUrl: string
  dataUrl?: string | null
}

export interface ProcedureStep {
  id: string
  title: string
  body: string
  check?: string
  safety?: string[]
  images: KnowledgeImage[]
  videoUrl?: string | null
  videoSourceUrl?: string | null
}

export interface MaintenanceProcedure {
  id: string
  title: string
  printerModels: string[]
  category: KnowledgeCategory
  summary: string
  source: KnowledgeSource
  safety: string[]
  tools: string[]
  parts: string[]
  steps: ProcedureStep[]
  updatedAt: string
}

export interface KnowledgeArticle {
  id: string
  title: string
  category: KnowledgeCategory
  printerModels: string[]
  tags: string[]
  summary: string
  body: string
  source: KnowledgeSource
  updatedAt: string
}

export interface MaintenanceInterval {
  months?: number
  days?: number
  hours?: number
  spools?: number
  basis: 'manufacturer' | 'recommended'
  note?: string
}

export interface MaintenanceTaskDefinition {
  id: string
  title: string
  description: string
  printerModels: string[]
  procedureId: string
  kind: 'manufacturer' | 'recommended'
  interval: MaintenanceInterval | null
  condition?: string
  priority: 'normal' | 'high'
  sourceUrl: string
  sourceTitle: string
}

export type MaintenanceTaskState = 'overdue' | 'due_soon' | 'scheduled' | 'not_done' | 'condition'

export interface MaintenanceRecord {
  id: string
  deviceId: string
  taskId: string
  title: string
  performedAt: string
  hoursAtService: number | null
  note: string
  parts: string[]
  sourceUrl: string
  procedureId: string | null
  confirmedByUser: true
  attachmentIds: string[]
}

export interface PendingMaintenanceRecord {
  id: string
  deviceId: string
  taskId: string
  title: string
  requestedAt: string
  hoursAtService: number | null
  note: string
  parts: string[]
  sourceUrl: string
  procedureId: string | null
  attachmentIds: string[]
}

export interface DiagnosticRecord {
  id: string
  deviceId: string
  createdAt: string
  subject: 'print' | 'equipment' | 'text'
  summary: string
  causes: string[]
  recommendations: string[]
  confirmed: false
  photoIds: string[]
  sourceUrl?: string | null
}

export interface MaintenanceTaskStatus {
  task: MaintenanceTaskDefinition
  status: MaintenanceTaskState
  lastRecord: MaintenanceRecord | null
  nextDueAt: string | null
  nextDueHours: number | null
  dueNote: string
  hoursAtLastService: number | null
}

export interface MaintenanceDashboard {
  deviceId: string
  deviceName: string
  printerProfileId: string | null
  hours: number
  hoursSource: 'printer' | 'print_log' | 'manual' | 'estimate' | 'none'
  hoursNote: string
  jobsCount: number
  tasks: MaintenanceTaskStatus[]
  history: MaintenanceRecord[]
  diagnostics: DiagnosticRecord[]
  pending: PendingMaintenanceRecord[]
  lastCalculatedAt: string
}

export type CalibrationKind = 'flow' | 'pressure_advance' | 'temperature' | 'max_volumetric' | 'retraction'

export interface FlowCalibrationPreparation {
  gcodePath: string
  blocks: Array<{
    name: string
    modifierPercent: number
  }>
  layerHeight: number
  notes: string[]
}

export interface CalibrationResultInput {
  deviceId?: string | null
  /** Material the calibration was made for (defaults to the project material). */
  materialId?: string | null
  kind: CalibrationKind
  value: number
  note?: string
  procedureId?: string | null
}

export interface CalibrationApplyResult {
  kind: CalibrationKind
  value: number
  previous: number | null
  project: ProjectState
  pending: PendingMaintenanceRecord | null
  sourceUrl: string
  needsReslice: true
}

export interface ProjectPlate {
  id: string
  index: number
  modelIds: string[]
  /** Placement of each model on the bed, in millimetres. */
  placements: Array<{ modelId: string; x: number; y: number; width: number; depth: number; rotation: 0 | 90 }>
  sliceId?: string
  jobId?: string
}

export interface ProjectState {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  models: ModelRecord[]
  activeModelId: string | null
  /** Non-empty only for projects that need more than one plate. */
  plates?: ProjectPlate[]
  activePlateId?: string | null
  printerId: string
  deviceId: string | null
  materialId: string
  materialColor: string | null
  settings: PrintSettings
  slices: SliceRecord[]
  jobs: PrintJob[]
  cutPlans?: CutPlan[]
  attachments: ChatAttachment[]
  messages: ChatMessage[]
}

export interface ProjectSummary {
  id: string
  name: string
  modelName: string | null
  updatedAt: string
  sliceCount: number
}

export interface AppSettings {
  schemaVersion: number
  ai: {
    provider: 'ollama' | 'openai'
    endpoint: string
    model: string
    visionModel: string
    apiKey: string
    visionProvider: 'ollama' | 'openai'
    visionEndpoint: string
    visionApiKey: string
  }
  orcaPath: string
  activeProjectId: string | null
  seeded: boolean
  setupCompleted: boolean
}

export interface PublicAppSettings {
  ai: {
    provider: 'ollama' | 'openai'
    endpoint: string
    model: string
    visionModel: string
    hasApiKey: boolean
    visionProvider: 'ollama' | 'openai'
    visionEndpoint: string
    hasVisionApiKey: boolean
  }
  orcaPath: string
}

export interface AiStatus {
  available: boolean
  provider: string
  model: string
  models: string[]
  message: string
  visionModel?: string
  visionAvailable?: boolean
  visionMessage?: string
  visionModels?: string[]
}

export interface AiModelQuery {
  provider: 'ollama' | 'openai'
  endpoint: string
  apiKey?: string
}

export interface OrcaStatus {
  available: boolean
  version: string | null
  path: string | null
  message: string
}

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'not-available'; version: string }
  | { state: 'available'; version: string }
  | { state: 'downloading'; version?: string; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string }
  | { state: 'disabled'; message: string }
  | { state: 'portable' }

export type OctoPrintConnection = 'offline' | 'connecting' | 'online' | 'auth_required' | 'error'
export type OctoPrintState = 'idle' | 'preparing' | 'printing' | 'paused' | 'finished' | 'failed' | 'cancelled' | 'unknown'

export type PrinterTransportId =
  | 'bambu'
  | 'octoprint'
  | 'moonraker'
  | 'qidi'
  | 'prusalink'
  | 'crealityprint'
  | 'anycubic'
  | 'flashforge'
  | 'elegoo'
  | 'export'

export interface PrinterAdapterCapabilities {
  connect: boolean
  status: boolean
  upload: boolean
  start: boolean
  pause: boolean
  cancel: boolean
  camera: boolean
  ams: boolean
}

export interface OctoPrintDevice {
  id: string
  name: string
  baseUrl: string
  protocol: 'octoprint' | 'moonraker' | null
  transport?: PrinterTransportId
  capabilities?: PrinterAdapterCapabilities
  connection: OctoPrintConnection
  status: OctoPrintState
  rawState: string
  nozzleTemp: number | null
  nozzleTarget: number | null
  bedTemp: number | null
  bedTarget: number | null
  progress: number | null
  remainingSeconds: number | null
  jobName: string | null
  jobFile: string | null
  error: string | null
  lastSeenAt: string | null
}

export interface OctoPrintAddInput {
  name: string
  baseUrl: string
  apiKey: string
  protocol?: 'auto' | 'octoprint' | 'moonraker'
  transport?: PrinterTransportId
}

export interface BootstrapData {
  project: ProjectState
  projects: ProjectSummary[]
  printers: PrinterInfo[]
  materials: MaterialInfo[]
  devices: PrinterDevice[]
  octoprintDevices: OctoPrintDevice[]
  maintenance: MaintenanceDashboard | null
  settings: PublicAppSettings
  aiStatus: AiStatus
  orcaStatus: OrcaStatus
  appVersion: string
  showSetup: boolean
}

export interface GeometryPayload {
  modelId: string
  versionId: string
  positions: ArrayBuffer
  triangleCount: number
  dimensions: Vec3
  /** Per-triangle extruder (1-based): one byte per triangle, aligned with positions. */
  triangleExtruders?: ArrayBuffer
  /** Palette per extruder (index = extruder - 1). */
  extruderColors?: string[]
}

export interface GcodeLayerInfo {
  z: number
  vertexCount: number
  index: number
}

export interface GcodePreview {
  sliceId: string
  positions: ArrayBuffer
  colors: ArrayBuffer
  layers: GcodeLayerInfo[]
  segmentCount: number
  bounds: { min: Vec3; max: Vec3 }
  featureTotals: Record<string, { segments: number; color: string }>
  /** Multicolour preview: filament colour per extruder and segments drawn with it. */
  filamentColors?: string[]
  filamentSegments?: number[]
  parserLimitations: string[]
}

export interface AiRunStartEvent {
  type: 'run-start'
  runId: string
  messageId: string
  userMessage: ChatMessage
}

export interface AiStepEvent {
  type: 'step'
  runId: string
  step: ToolStep
}

export interface AiTextEvent {
  type: 'text'
  runId: string
  text: string
}

export interface AiRunCompleteEvent {
  type: 'run-complete'
  runId: string
  message: ChatMessage
}

export interface AiRunErrorEvent {
  type: 'run-error'
  runId: string
  error: string
  message: ChatMessage
}

export interface AiUiActionEvent {
  type: 'ui-action'
  action: 'open-material-catalog' | 'open-calibration'
}

export type AiEvent = AiRunStartEvent | AiStepEvent | AiTextEvent | AiRunCompleteEvent | AiRunErrorEvent | AiUiActionEvent

export interface IpcResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
}

export interface SliceRequest {
  modelId?: string
  printerId?: string
  deviceId?: string
  materialId?: string
  settings?: Partial<PrintSettings>
}

export interface PlateSliceSummary {
  index: number
  modelIds: string[]
  modelNames: string[]
  slice: SliceRecord
  jobId?: string
}

export interface SlicePlatesOutcome {
  project: ProjectState
  plates: PlateSliceSummary[]
  skipped: Array<{ id: string; name: string; reason: string }>
}

export interface DeviceManualInput {
  name: string
  profileId: string
  host: string
  serial: string
  accessCode: string
}

export interface AddDiscoveredDeviceInput {
  candidateId: string
  name?: string
  accessCode: string
}

export interface JobStartPreview {
  token: string
  expiresAt: string
  job: PrintJob
  device: PrinterDevice
  safetySummary: string[]
}

export type RendererApi = {
  getBootstrap: () => Promise<BootstrapData>
  refreshBootstrap: () => Promise<BootstrapData>
  sendAiMessage: (text: string, photoIds?: string[]) => Promise<IpcResult<{ runId: string }>>
  cancelAiRun: (runId: string) => Promise<IpcResult>
  onAiEvent: (callback: (event: AiEvent) => void) => () => void
  onProjectUpdated: (callback: (project: ProjectState) => void) => () => void
  onBootstrapUpdated: (callback: (data: BootstrapData) => void) => () => void
  onDevicesUpdated: (callback: (devices: PrinterDevice[]) => void) => () => void
  onOperationProgress: (callback: (progress: { stage: string; percent: number; message: string; operation: string }) => void) => () => void
  pickPhotos: () => Promise<IpcResult<ChatAttachment[]>>
  addPhotoPaths: (paths: string[]) => Promise<IpcResult<ChatAttachment[]>>
  addClipboardPhoto: () => Promise<IpcResult<ChatAttachment[]>>
  getAttachmentPreview: (attachmentId: string) => Promise<IpcResult<{ dataUrl: string }>>
  removeAttachment: (attachmentId: string) => Promise<IpcResult>
  clearChat: () => Promise<IpcResult<ProjectState>>
  saveDiagnostics: () => Promise<IpcResult<{ path: string } | null>>
  pickAndImportModels: () => Promise<IpcResult<ProjectState | null>>
  importModelPaths: (paths: string[]) => Promise<IpcResult<ProjectState>>
  selectPrinter: (printerId: string) => Promise<IpcResult<ProjectState>>
  selectDevice: (deviceId: string) => Promise<IpcResult<ProjectState>>
  selectMaterial: (materialId: string, color?: string | null) => Promise<IpcResult<ProjectState>>
  createCustomMaterial: (input: MaterialInput) => Promise<IpcResult<BootstrapData>>
  updateCustomMaterial: (materialId: string, input: MaterialInput) => Promise<IpcResult<BootstrapData>>
  deleteCustomMaterial: (materialId: string) => Promise<IpcResult<BootstrapData>>
  selectModel: (modelId: string) => Promise<IpcResult<ProjectState>>
  updatePrintSettings: (patch: Partial<PrintSettings>) => Promise<IpcResult<ProjectState>>
  applySmartSettings: () => Promise<IpcResult<ProjectState>>
  applySmartSupports: (modelId?: string) => Promise<IpcResult<{ project: ProjectState; overhang: number; supports: SupportMode }>>
  sliceCurrent: (request?: SliceRequest) => Promise<IpcResult<{ project: ProjectState; slice: SliceRecord }>>
  sliceEmbedded: () => Promise<IpcResult<{ project: ProjectState; slice: SliceRecord }>>
  prepareModel: (options?: { modelId?: string; printerId?: string; deviceId?: string; materialId?: string; settings?: Partial<PrintSettings> }) => Promise<IpcResult<{ project: ProjectState; slice: SliceRecord }>>
  validateSlice: (sliceId: string) => Promise<IpcResult<GcodeValidation>>
  setAmsMapping: (sliceId: string, mapping: number[]) => Promise<IpcResult<{ project: ProjectState; slice: SliceRecord }>>
  optimizeSlice: (sliceId: string, apply?: boolean) => Promise<IpcResult<GcodeOptimizationResult>>
  getGeometry: (modelId: string, versionId?: string) => Promise<GeometryPayload>
  getGcodePreview: (sliceId: string) => Promise<GcodePreview>
  exportModel: (modelId?: string) => Promise<IpcResult<{ path: string } | null>>
  openGcode: (sliceId?: string) => Promise<IpcResult>
  revealPath: (path: string) => Promise<IpcResult>
  openExternal: (url: string) => Promise<IpcResult>
  updateSettings: (patch: { ai?: Partial<AppSettings['ai']>; orcaPath?: string }) => Promise<IpcResult<BootstrapData>>
  testAiConnection: () => Promise<IpcResult<AiStatus>>
  detectOrca: () => Promise<IpcResult<OrcaStatus>>
  checkForUpdates: () => Promise<IpcResult<UpdateStatus>>
  getUpdateStatus: () => Promise<IpcResult<UpdateStatus>>
  installUpdate: () => Promise<IpcResult>
  completeSetup: () => Promise<IpcResult<BootstrapData>>
  copyText: (text: string) => void
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void
  listAiModels: (query?: AiModelQuery) => Promise<IpcResult<string[]>>
  discoverDevices: () => Promise<IpcResult<DeviceDiscoveryResult>>
  addDiscoveredDevice: (input: AddDiscoveredDeviceInput) => Promise<IpcResult<PrinterDevice>>
  addManualDevice: (input: DeviceManualInput) => Promise<IpcResult<PrinterDevice>>
  removeDevice: (deviceId: string) => Promise<IpcResult>
  connectDevice: (deviceId: string) => Promise<IpcResult<PrinterDevice>>
  disconnectDevice: (deviceId: string) => Promise<IpcResult<PrinterDevice>>
  refreshDevices: () => Promise<IpcResult<PrinterDevice[]>>
  updateDevice: (deviceId: string, patch: { name?: string; defaultMaterialId?: string | null; accessCode?: string }) => Promise<IpcResult<PrinterDevice>>
  octoPrintAdd: (input: OctoPrintAddInput) => Promise<IpcResult<OctoPrintDevice>>
  octoPrintRemove: (deviceId: string) => Promise<IpcResult>
  octoPrintConnect: (deviceId: string) => Promise<IpcResult<OctoPrintDevice>>
  octoPrintRefresh: (deviceId: string) => Promise<IpcResult<OctoPrintDevice>>
  octoPrintPickGcode: () => Promise<IpcResult<string | null>>
  octoPrintUpload: (deviceId: string, localPath: string) => Promise<IpcResult<{ remoteName: string; size: number }>>
  octoPrintStart: (deviceId: string, remoteName: string, confirmation: string) => Promise<IpcResult>
  octoPrintControl: (deviceId: string, action: 'pause' | 'resume' | 'cancel') => Promise<IpcResult<OctoPrintDevice>>
  updateDeviceSettings: (deviceId: string, settings: PrintSettings) => Promise<IpcResult<BootstrapData>>
  addVirtualAmsDevice: () => Promise<IpcResult<BootstrapData>>
  updateDeviceSlots: (deviceId: string, slots: PrinterSlot[]) => Promise<IpcResult<BootstrapData>>
  updateExternalSlots: (deviceId: string, slots: PrinterSlot[]) => Promise<IpcResult<BootstrapData>>
  updateAmsSlots: (deviceId: string, slots: PrinterSlot[]) => Promise<IpcResult<BootstrapData>>
  setDeviceMaterial: (deviceId: string, materialId: string) => Promise<IpcResult<BootstrapData>>
  uploadJob: (jobId: string) => Promise<IpcResult<PrintJob>>
  deleteJob: (jobId: string) => Promise<IpcResult<ProjectState>>
  deleteSlice: (sliceId: string) => Promise<IpcResult<ProjectState>>
  dispatchJob: (sliceId: string, deviceIds: string[], upload?: boolean) => Promise<IpcResult<JobDispatchResult>>
  prepareJobStart: (jobId: string) => Promise<IpcResult<JobStartPreview>>
  confirmJobStart: (token: string, confirmationText: string) => Promise<IpcResult<PrintJob>>
  controlJob: (jobId: string, action: 'pause' | 'resume' | 'cancel', confirmationText?: string) => Promise<IpcResult<PrintJob>>
  setAutoSwitchFilament: (deviceId: string, enabled: boolean) => Promise<IpcResult>
  getMaintenanceDashboard: (deviceId?: string) => Promise<IpcResult<MaintenanceDashboard>>
  setMaintenanceHours: (deviceId: string, hours: number) => Promise<IpcResult<MaintenanceDashboard>>
  listMaintenanceProcedures: (printerId?: string) => Promise<IpcResult<Array<{ id: string; title: string; printerModels: string[]; category: KnowledgeCategory; summary: string; source: KnowledgeSource }>>>
  getMaintenanceProcedure: (procedureId: string) => Promise<IpcResult<MaintenanceProcedure>>
  searchKnowledge: (query: string, printerId?: string) => Promise<IpcResult<Array<{ id: string; kind: 'procedure' | 'article'; title: string; summary: string; source: KnowledgeSource; category: KnowledgeCategory }>>>
  getKnowledgeArticle: (articleId: string) => Promise<IpcResult<KnowledgeArticle>>
  requestMaintenanceRecord: (input: {
    deviceId: string
    taskId: string
    note?: string
    parts?: string[]
    attachmentIds?: string[]
  }) => Promise<IpcResult<PendingMaintenanceRecord>>
  confirmMaintenanceRecord: (deviceId: string, pendingId: string) => Promise<IpcResult<MaintenanceDashboard>>
  cancelMaintenanceRecord: (deviceId: string, pendingId: string) => Promise<IpcResult<MaintenanceDashboard>>
  checkProcedurePhoto: (deviceId: string, procedureId: string, stepIndex: number, photoIds: string[]) => Promise<IpcResult<{ report: VisionReport }>>
  openOrcaSlicer: () => Promise<IpcResult>
  applyCalibrationResult: (input: CalibrationResultInput) => Promise<IpcResult<CalibrationApplyResult>>
  prepareFlowCalibration: (materialId?: string) => Promise<IpcResult<FlowCalibrationPreparation>>
  printFlowCalibration: (deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; blocks: Array<{ name: string; modifierPercent: number }>; layerHeight: number }>>
  printTemperatureCalibration: (deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; temperatures: number[] }>>
  printPressureAdvanceCalibration: (deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; values: number[] }>>
  preparePressureAdvanceCalibration: (materialId?: string) => Promise<IpcResult<{ gcodePath: string; values: number[] }>>
  printRetractionCalibration: (deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; values: number[] }>>
  printVolumetricCalibration: (deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; values: number[] }>>
  prepareVolumetricCalibration: (materialId?: string) => Promise<IpcResult<{ gcodePath: string; values: number[] }>>
  prepareRetractionCalibration: (materialId?: string) => Promise<IpcResult<{ gcodePath: string; values: number[] }>>
  prepareTemperatureCalibration: (materialId?: string) => Promise<IpcResult<{ gcodePath: string; temperatures: number[]; notes: string[] }>>
  openCalibrationTest: (kind: CalibrationKind) => Promise<IpcResult<{ path: string }>>
  prepareSupportTest: (variant?: 'quick' | 'full') => Promise<IpcResult<ProjectState>>
  printObjectTest: (kind: 'support_top_z' | 'bridge_flow', deviceId?: string, materialId?: string) => Promise<IpcResult<{ remoteName: string; values: number[] }>>
  createProject: (name: string) => Promise<IpcResult<BootstrapData>>
  switchProject: (projectId: string) => Promise<IpcResult<BootstrapData>>
  renameProject: (projectId: string, name: string) => Promise<IpcResult<BootstrapData>>
  deleteProject: (projectId: string) => Promise<IpcResult<BootstrapData>>
  deleteModel: (modelId: string) => Promise<IpcResult<ProjectState>>
  renameModel: (modelId: string, name: string) => Promise<IpcResult<ProjectState>>
  getVersionGeometry: (modelId: string, versionId: string) => Promise<GeometryPayload>
  analyzeModel: (modelId?: string, versionId?: string) => Promise<IpcResult<{ project: ProjectState; summary: string }>>
  cloneOnPlate: (options?: { modelId?: string; count?: number; gapMm?: number }) => Promise<IpcResult<{ project: ProjectState; summary: string; versionId: string }>>
  proposeCutPlan: (request: CutPlanRequest) => Promise<IpcResult<{ project: ProjectState; plan: CutPlan; summary: string }>>
  prepareCutHandoff: (planId: string) => Promise<IpcResult<CutHandoffResult>>
  pickAndImportCutResult: (planId: string) => Promise<IpcResult<CutImportResult | null>>
  repairModel: (modelId?: string) => Promise<IpcResult<{ project: ProjectState; summary: string }>>
  transformModel: (modelId: string | undefined, options: {
    scalePercent?: { x?: number; y?: number; z?: number }
    rotateDeg?: { x?: number; y?: number; z?: number }
    moveMm?: { x?: number; y?: number; z?: number }
    centerXY?: boolean
  }) => Promise<IpcResult<{ project: ProjectState; summary: string }>>
  autoOrientModel: (modelId?: string) => Promise<IpcResult<{ project: ProjectState; summary: string }>>
  centerModel: (modelId?: string) => Promise<IpcResult<{ project: ProjectState; summary: string }>>
  activateVersion: (modelId: string, versionId: string) => Promise<IpcResult<ProjectState>>
  setModelExtruderColors: (modelId: string, versionId: string, colors: string[]) => Promise<IpcResult<ProjectState>>
  createCalibrationCube: (sizeMm?: number) => Promise<IpcResult<ProjectState>>
  minimizeWindow: () => void
  toggleMaximize: () => void
  closeWindow: () => void
  getPathForFile: (file: File) => string
}

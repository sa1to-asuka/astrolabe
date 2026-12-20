/** Versioned document boundary, shared by solving, stacking and future editing tools. */
export interface ImageAsset {
  id: string; name: string; path: string; previewPath: string; thumbPath?: string;
  originalPath?: string;
  width: number; height: number; bytes: number;
  isRaw?: boolean; importMs?: number; cacheHit?: boolean;
  camera?: CameraMetadata;
  kind?: 'original' | 'stacked' | 'processed';
}
export interface CameraMetadata {
  make?: string; model?: string; lens?: string;
  focalLengthMm?: number; focalLength35mm?: number; aperture?: number;
  exposureSeconds?: number; iso?: number; fovWidthDeg?: number;
  capturedAt?: string; capturedTimezone?: string;
}
export interface SkyPoint { ra: number; dec: number }
export interface PixelPoint { x: number; y: number }
export interface SipPolynomial { order: number; coefficients: [number, number, number][] }
export interface CorrectionCoefficient { i: number; j: number; dx: number; dy: number }
export interface PixelCorrection { coefficients: CorrectionCoefficient[]; maxCorrectionPx: number }
export interface WcsSolution {
  crval: [number, number]; crpix: [number, number]; cd: [[number, number], [number, number]];
  a?: SipPolynomial; b?: SipPolynomial;
  pixelCorrection?: PixelCorrection;
  width: number; height: number;
}
export type RefinementStatus = 'direct' | 'refined' | 'rejected';
export interface SolveQuality {
  status: RefinementStatus; matchedStars: number;
  residualBeforePx: number; residualAfterPx: number; crossValidationPx: number;
}
export interface CatalogAlignmentQuality {
  status: 'aligned' | 'retained';
  matchedStars: number;
  residualBeforePx: number;
  residualAfterPx: number;
  crossValidationPx: number;
  modelTerms: number;
}
export interface CatalogAlignmentAnchor {
  ra: number;
  dec: number;
  label: string;
  mag: number;
  predictedX: number;
  predictedY: number;
  x: number;
  y: number;
  residualPx: number;
}
export interface DetectedStar { x: number; y: number; intensity: number }
export interface SolveAnchor {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  inlier: boolean;
  guideIndex?: number;
  label?: string;
}
export interface SolveResult {
  wcs: WcsSolution; quality?: SolveQuality; catalogAlignment?: CatalogAlignmentQuality;
  catalogAnchors?: CatalogAlignmentAnchor[];
  elapsedMs: number; engine: string; log: string; detectedStars?: DetectedStar[];
}
export type JobStage = 'preparing' | 'extracting' | 'matching' | 'verifying' | 'refining' | 'calibrating' | 'positioning' | 'projecting' | 'complete' | 'failed' | 'cancelled';
export interface JobEvent {
  jobId: string; stage: JobStage; message: string; elapsedMs: number; progress: number;
  stars?: DetectedStar[]; anchors?: SolveAnchor[];
}
export interface RuntimeStatus { ready: boolean; enginePath: string | null; indexPath: string; indexCount: number; reason: string }
export interface Constellation {
  id: string; name: string; latin: string;
  lines: [number, number][][];
  anchor: [number, number];
}
export type VertexBinding = 'catalog' | 'measured' | 'projected';
export interface ProjectedNode extends PixelPoint {
  measured: boolean;
  binding: VertexBinding;
  confidence: number;
  ra?: number;
  dec?: number;
  mag?: number;
  designation?: string;
  chineseName?: string;
}
export interface ProjectedConstellationArt {
  file: string;
  width: number;
  height: number;
  /** 2D affine matrix [a, b, c, d, e, f] mapping artwork (x, y) -> photo (X, Y) */
  matrix: [number, number, number, number, number, number];
}
export interface ProjectedConstellation {
  id: string; name: string; latin: string;
  paths: PixelPoint[][]; nodes: ProjectedNode[]; label: PixelPoint; visibleFraction: number;
  measuredNodes: number;
  totalNodes: number;
  art?: ProjectedConstellationArt;
}
export interface StarCatalogEntry { ra: number; dec: number; mag: number; bayer: string; con: string; name: string }
export interface ProjectedStar extends StarCatalogEntry { x: number; y: number; label: string; bayerLabel: string; chineseName: string }
export interface DeepSkyCatalogObject {
  name: string; ra: number; dec: number; type: string;
  magnitude: number | null; majorAxis: number | null; minorAxis: number | null;
  surfaceBrightness: number | null; constellation: string;
  aliases: string[]; commonNames: string[]; catalogs: string[];
}
export interface ProjectedDeepSky extends DeepSkyCatalogObject {
  x: number; y: number; label: string; detail: string;
  preferredCatalog: string; angularScalePx: number;
}
export interface SeasonalStar {
  hip: number; ra: number; dec: number; magnitude: number;
  properName: string; chineseName: string; bayer: string; constellation: string;
}
export interface SeasonalPattern {
  id: string; name: string; season: string; ra: number; dec: number;
  lines: [number, number][]; nodes: SeasonalStar[];
}
export interface ProjectedSeasonalStar extends SeasonalStar {
  x: number; y: number; label: string; measured: boolean;
}
export interface ProjectedSeasonalPattern {
  id: string; name: string; season: string;
  segments: [PixelPoint, PixelPoint][]; nodes: ProjectedSeasonalStar[];
  label: PixelPoint; visibleFraction: number;
}
export interface ChineseAsterismStar {
  hip: number; ra: number; dec: number; magnitude: number;
  properName: string; bayer: string; constellation: string;
}
export interface ChineseAsterism {
  id: string; name: string; englishName: string;
  group: 'enclosure' | 'mansion';
  lines: number[][];
  labelRa: number; labelDec: number;
}
export interface ProjectedChineseAsterismStar extends ChineseAsterismStar {
  x: number; y: number;
}
export interface ProjectedChineseAsterism {
  id: string; name: string; englishName: string;
  group: 'enclosure' | 'mansion';
  paths: PixelPoint[][];
  nodes: ProjectedChineseAsterismStar[];
  label: PixelPoint;
  visibleFraction: number;
}
export interface ProjectedPlanet {
  id: string; name: string; englishName: string; symbol: string;
  ra: number; dec: number; x: number; y: number; label: string;
}
export interface AnnotationSettings {
  constellationLines: boolean;
  constellationFigures: boolean;
  constellationNames: boolean;
  starChineseNames: boolean;
  starDesignations: boolean;
  detectedStars: boolean;
  planets: boolean;
  brightDeepSky: boolean;
  seasonalStars: boolean;
  chineseAsterisms: boolean;
  messier: boolean;
  caldwell: boolean;
  melotte: boolean;
  ngcIc: boolean;
  equatorialGrid: boolean;
  eclipticEquator: boolean;
  galacticPlane: boolean;
}
export interface AnnotationStyle { color: string; opacity: number; lineWidth: number; fontSize: number }
export interface AnnotationLayer { id: string; constellationId: string; visible: boolean; labelOffset: PixelPoint }
/** Future processors operate on linear high-depth buffers, never on an 8-bit viewport preview. */
export interface ProcessingNode { id: string; kind: 'exposure' | 'curves' | 'whiteBalance' | 'saturation'; enabled: boolean; parameters: Record<string, number | number[]> }
export type StackMethod = 'winsorized' | 'sigmaClip' | 'median' | 'mean' | 'maximum' | 'cometTrail';
export interface SubframeQuality {
  assetId: string;
  name: string;
  starCount: number;
  medianFwhmPx: number;
  medianEccentricity: number;
  skyBackground: number;
  skyNoise: number;
  score: number;
  recommendedKeep: boolean;
  rejectReason?: string | null;
}
export interface MasterFrameRecord {
  id: string;
  kind: 'dark' | 'flat' | 'bias';
  name: string;
  frameCount: number;
  width: number;
  height: number;
  cameraModel?: string | null;
  iso?: number | null;
  exposureSeconds?: number | null;
  createdAt: string;
  path: string;
}
export interface StackRequest {
  jobId: string;
  lightIds: string[];
  darkIds: string[];
  flatIds: string[];
  biasIds: string[];
  method: StackMethod;
  sigmaLow: number;
  sigmaHigh: number;
  alignStars: boolean;
  drizzle2x: boolean;
  skyFraction: number;
  useRawLinear: boolean;
  fullResolution: boolean;
  freezeForeground?: boolean;
  skyMaskWidth?: number;
  skyMaskHeight?: number;
  skyMask?: number[];
  maskFeatherPx?: number;
  trailDecay?: number;
  rejectStreaks?: boolean;
  masterDarkId?: string | null;
  masterFlatId?: string | null;
  masterBiasId?: string | null;
}
export interface FrameAlignmentReport {
  assetId: string;
  name: string;
  accepted: boolean;
  isReference: boolean;
  matchedStars: number;
  dxPx: number;
  dyPx: number;
  rotationDeg: number;
  rmsPx: number;
  reason?: string | null;
}
export interface StackResult {
  asset: ImageAsset;
  method: StackMethod;
  framesTotal: number;
  framesAccepted: number;
  framesRejected: number;
  averageRmsPx: number;
  usedRawLinear: boolean;
  elapsedMs: number;
  reports: FrameAlignmentReport[];
}
export interface StackProgressEvent {
  jobId: string;
  stage: string;
  message: string;
  progress: number;
  currentFrame: number;
  totalFrames: number;
  elapsedMs: number;
}
export interface AutoAnalysisResult {
  mtfShadow: number;
  mtfMidtone: number;
  bgOffset: [number, number, number];
  skyMedian: number;
  skySigma: number;
}
export interface DenoiseMetrics {
  noiseBefore: number;
  noiseAfter: number;
  noiseReductionPct: number;
  chromaReductionPct: number;
  starsProtected: number;
}
export interface DenoiseProgressEvent {
  jobId: string;
  stage: string;
  message: string;
  progress: number;
  elapsedMs: number;
}
export interface DbeSample {
  x: number;
  y: number;
  radius?: number;
}
export interface ToneCurves {
  master: [number, number][];
  r: [number, number][];
  g: [number, number][];
  b: [number, number][];
}
export interface ProcessPreviewResult {
  previewPath: string;
  denoisedBasePath: string;
  sourcePreviewPath?: string;
  dbeBackgroundPath?: string;
  width: number;
  height: number;
  histogram: [number[], number[], number[]];
  usedRawLinear: boolean;
  elapsedMs: number;
  metrics: DenoiseMetrics;
}
export interface ExportProcessedResult {
  path: string;
  width: number;
  height: number;
  format: string;
  bytes: number;
  elapsedMs: number;
}
export interface FolderScanResult {
  paths: string[];
  totalFound: number;
  pairedSkipped: number;
}
export interface CacheBucket {
  scope: string;
  label: string;
  files: number;
  bytes: number;
}
export interface CacheStats {
  totalBytes: number;
  totalFiles: number;
  buckets: CacheBucket[];
}
export interface UserPreset {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  params: Record<string, unknown>;
}
export interface CustomSkyPin {
  id: string;
  x: number;
  y: number;
  ra?: number;
  dec?: number;
  text: string;
  color?: string;
}
export interface PosterFrameOptions {
  enabled: boolean;
  theme: 'dark' | 'light';
  title: string;
  location: string;
  author: string;
  showExif: boolean;
  showFov: boolean;
}
export interface ImportedFolder {
  path: string;
  recursive: boolean;
  preferRawOverJpg: boolean;
}
export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  appMode: 'installed' | 'portable' | 'dev';
  recommendedAssetName?: string | null;
  recommendedDownloadUrl?: string | null;
  recommendedSize?: number | null;
}

export interface WorkspaceSession {
  schemaVersion: 1;
  savedAt: string;
  assetPaths: string[];
  activePath?: string;
  solutionsByPath: Record<string, SolveResult>;
  pinsByPath?: Record<string, CustomSkyPin[]>;
  annotation?: AnnotationSettings;
  style?: AnnotationStyle;
  importedFolders?: ImportedFolder[];
  excludedPaths?: string[];
}
export interface ProjectDocument {
  schemaVersion: 1; asset: ImageAsset; solution: SolveResult | null;
  annotations: AnnotationLayer[]; settings: AnnotationSettings; style: AnnotationStyle; processing: ProcessingNode[];
}

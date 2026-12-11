export interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  readonly VITE_BASE_PATH?: string;
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_POSTHOG_KEY?: string;
  readonly VITE_POSTHOG_HOST?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly BASE_URL: string;
}

export interface ImportMeta {
  readonly env: ImportMetaEnv;
}

export interface DbAdapter {
  get<T = Record<string, any>>(sql: string, params?: any[]): Promise<T | null | undefined>;
  all<T = Record<string, any>>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): Promise<{ changes?: number; meta?: { changes?: number } } | any>;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
  wallet_address: string;
  custom_payout_address?: string;
  is_admin?: number | boolean;
  encrypted_wallet_json?: string;
  created_at?: string;
}

export interface AnchorOffset {
  dx: number;
  dy: number;
  dz: number;
  yaw: number;
}

export interface OrbKeyframeFeature {
  u: number;
  v: number;
  x: number;
  y: number;
  z: number;
  angle: number;
  response: number;
  descB64: string;
}

export interface OrbProof {
  descriptorDigest: string;
  inlierCount: number;
  reprojectionErrorPx: number;
  matchedDescriptors?: Array<{
    keyframeIndex?: number;
    featureIndex?: number;
    liveDescB64: string;
    u: number;
    v: number;
  }>;
}

export interface PasskeyAssertion {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetAfterSec: number;
}

export interface OperationalHealthReport {
  status: string;
  timestamp: string;
  chain: Record<string, any>;
  ipfsProvider: string;
  relayerTodayOps: number;
  counts: {
    sculptures: number;
    revisions: number;
    landmarks: number;
    passkeys: number;
    rateLimitTrips24h: number;
    pinFailures24h: number;
    abuseThrottledActors?: number;
    abuseEscalations24h?: number;
  };
  recentAlerts: Array<{
    id: string;
    category: string;
    status: string;
    detail: string;
    createdAt: string;
  }>;
}

export type FrameworkUserRole = 'landholder' | 'dao_member' | 'other_human' | 'ai_agent';
export type PublicEditMode = 'proposal_required' | 'open_direct' | 'restricted';
export type TriggerType = 'press_tap' | 'move_drag' | 'proximity_enter' | 'chat_command';
export type LinkType = 'land' | 'sculpture' | 'web' | 'media' | 'old_medium' | 'app' | 'transport';
export type LinkDirection = 'pull' | 'send' | 'bidirectional';
export type LinkFullResPolicy = 'creator_url' | 'linked_app' | 'on_land_unlock';
export type ProposalQueueType =
  | 'edit'
  | 'trigger'
  | 'link'
  | 'transport'
  | 'dao_config'
  | 'dao_treasury'
  | 'activity';
export type DaoPreset = '3-of-5' | '5-of-9' | '6-of-11';

export interface LandTriggerRecord {
  id: string;
  parcelId: string;
  sculptureId: string;
  targetType: 'land' | 'sculpture';
  triggerType: TriggerType;
  name: string;
  description: string;
  isHidden: boolean;
  unlockMode: 'none' | 'chat_command' | 'key' | 'physical_key';
  unlockHint: string;
  chatCommand: string;
  proximityRadiusM: number;
  actionType: string;
  actionPayload: Record<string, any>;
  physicsMeta: Record<string, any>;
  cooldownSec: number;
  enabled: boolean;
  fireCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EntityLinkRecord {
  id: string;
  parcelId: string;
  sculptureId: string;
  entityType: 'land' | 'sculpture';
  linkType: LinkType;
  direction: LinkDirection;
  title: string;
  description: string;
  targetUrl: string;
  targetParcelId: string;
  targetSculptureId: string;
  surfaceAttachment: Record<string, any>;
  isHidden: boolean;
  unlockTriggerId: string;
  media: {
    mimeType: string;
    byteLength: number;
    previewUrl: string;
    previewR2Key: string;
    previewWidth: number;
    previewHeight: number;
    previewStatus: 'none' | 'ready' | 'pending' | 'rejected';
    fullResPolicy: LinkFullResPolicy;
    fullResUrl: string;
  };
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GovernanceProposalRecord {
  id: string;
  parcelId: string;
  sculptureId: string;
  queueType: ProposalQueueType;
  action: string;
  title: string;
  summary: string;
  payload: Record<string, any>;
  payloadHash: string;
  proposerSub: string;
  proposerRole: FrameworkUserRole;
  governanceMode: 'landholder' | 'dao';
  requiredApprovals: number;
  acceptCount: number;
  rejectCount: number;
  requiresPresence: boolean;
  requiresPol: boolean;
  status: 'pending' | 'accepted' | 'rejected' | 'expired';
  createdAt: string;
  updatedAt: string;
  resolvedAt: string;
  expiresAt: string;
}

export interface LandDaoConfigRecord {
  parcelId: string;
  status: string;
  preset: DaoPreset;
  quorumThreshold: number;
  memberCap: number;
  originalLandholderSub: string;
  originalLandholderDelegated: boolean;
  requirePresenceChat: boolean;
  requirePresenceProposals: boolean;
  requirePresenceMajorDecisions: boolean;
  requirePolMajorDecisions: boolean;
  treasuryContractAddress: string;
  treasuryChainId: number;
  treasurySpendNonce: number;
  members: Array<{
    id: string;
    userSub: string;
    walletAddress: string;
    displayName: string;
    seatIndex: number;
    source: string;
    joinedAt: string;
  }>;
}

export type TransportKind = 'viewport' | 'entity';
export type FeaturePersistencePolicy = 'keep_all' | 'keep_links_only' | 'strip_all';
export type PhysicalKeyOutcomeType =
  | 'transport_user'
  | 'transport_digital_twin'
  | 'transport_both'
  | 'faucet_reward'
  | 'trigger';

export interface TransportRequestRecord {
  id: string;
  transportKind: TransportKind;
  sourceParcelId: string;
  targetParcelId: string;
  sculptureId: string;
  linkId: string;
  featurePersistencePolicy: FeaturePersistencePolicy;
  resolvedPersistencePolicy: FeaturePersistencePolicy | '';
  sourceConsentStatus: string;
  targetConsentStatus: string;
  replayNonce: string;
  nonceConsumed: boolean;
  status: 'pending' | 'ready' | 'executed' | 'rejected' | 'expired';
  createdAt: string;
  updatedAt: string;
  executedAt: string;
  expiresAt: string;
}

export interface PhysicalKeyObjectRecord {
  id: string;
  parcelId: string;
  name: string;
  description: string;
  objectCategory: string;
  requiredCameras: number;
  sessionWindowSec: number;
  maxDistanceM: number;
  outcomeType: PhysicalKeyOutcomeType;
  outcomePayload: Record<string, any>;
  enabled: boolean;
  consensusCount: number;
  lastConsensusAt: string;
}

export interface ActivityDefinitionV1 {
  schemaVersion: 'spray-activity-v1';
  templateId?: string;
  title: string;
  description?: string;
  category: string;
  difficulty: 'simple' | 'medium' | 'advanced';
  triggers: Array<Record<string, any>>;
  links: Array<Record<string, any>>;
  transports: Array<Record<string, any>>;
  consensusKeys: Array<Record<string, any>>;
  rewards: Array<Record<string, any>>;
  steps: Array<{ order: number; title: string; instruction: string; primitiveRef?: string }>;
  physicsMeta?: Record<string, any>;
  handInteraction?: Record<string, any>;
  interfaceHints?: Record<string, any>;
}

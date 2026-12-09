import {
  AREA_HALF_SPAN_METERS,
  AREA_LIMIT_BLOCKS,
  HUMAN_MAX_DRAW_SPAN_FEET,
  HUMAN_MAX_DRAW_SPAN_METERS,
  POLICY,
  VOXEL_STEP
} from '../../shared/constants.mjs';
import { sanitizeAndValidateText } from '../../shared/textGuard.mjs';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeVoxels(
  voxels,
  { maxHorizontalSpanMeters = HUMAN_MAX_DRAW_SPAN_METERS } = {}
) {
  const errors = [];
  if (!Array.isArray(voxels) || voxels.length < POLICY.minVoxels || voxels.length > POLICY.maxVoxels) {
    errors.push(`Sculpture must contain between ${POLICY.minVoxels} and ${POLICY.maxVoxels} 3D voxels.`);
  }

  const cleanVoxels = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let outerMinX = Infinity;
  let outerMaxX = -Infinity;
  let outerMinZ = Infinity;
  let outerMaxZ = -Infinity;

  if (Array.isArray(voxels)) {
    for (let i = 0; i < Math.min(voxels.length, POLICY.maxVoxels); i++) {
      const v = voxels[i];
      const x = Number(v?.x);
      const y = Number(v?.y);
      const z = Number(v?.z);
      const scale = Number(v?.scale ?? 1);
      const color = typeof v?.color === 'string' && HEX_COLOR_RE.test(v.color) ? v.color : '#ff3e7f';
      const material = v?.material === 'neon' || v?.material === 'glass' ? v.material : 'matte';

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        errors.push(`Voxel #${i + 1} has invalid coordinates.`);
        break;
      }
      if (
        Math.abs(x) > AREA_HALF_SPAN_METERS ||
        Math.abs(y) > AREA_HALF_SPAN_METERS ||
        Math.abs(z) > AREA_HALF_SPAN_METERS
      ) {
        errors.push(
          `Voxel coordinates exceed ${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS} block area bounds.`
        );
        break;
      }
      const rx = Math.round(x * 1000) / 1000;
      const ry = Math.round(y * 1000) / 1000;
      const rz = Math.round(z * 1000) / 1000;
      const clampedScale = Math.min(10, Math.max(0.25, Number.isFinite(scale) ? scale : 1));
      const halfExtent = (VOXEL_STEP * clampedScale) * 0.5;
      if (rx < minX) minX = rx;
      if (ry < minY) minY = ry;
      if (rz < minZ) minZ = rz;
      if (rx > maxX) maxX = rx;
      if (ry > maxY) maxY = ry;
      if (rz > maxZ) maxZ = rz;
      if (rx - halfExtent < outerMinX) outerMinX = rx - halfExtent;
      if (rx + halfExtent > outerMaxX) outerMaxX = rx + halfExtent;
      if (rz - halfExtent < outerMinZ) outerMinZ = rz - halfExtent;
      if (rz + halfExtent > outerMaxZ) outerMaxZ = rz + halfExtent;

      cleanVoxels.push({
        x: rx,
        y: ry,
        z: rz,
        color,
        material,
        scale: clampedScale
      });
    }
  }

  if (cleanVoxels.length > 0) {
    const spanBlocksX = Math.round((maxX - minX) / VOXEL_STEP) + 1;
    const spanBlocksY = Math.round((maxY - minY) / VOXEL_STEP) + 1;
    const spanBlocksZ = Math.round((maxZ - minZ) / VOXEL_STEP) + 1;
    if (
      spanBlocksX > AREA_LIMIT_BLOCKS ||
      spanBlocksY > AREA_LIMIT_BLOCKS ||
      spanBlocksZ > AREA_LIMIT_BLOCKS
    ) {
      errors.push(
        `Sculpture dimensions exceed the ${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS}x${AREA_LIMIT_BLOCKS} block area limit.`
      );
    }
    const maxHoriz = Number(maxHorizontalSpanMeters);
    if (
      Number.isFinite(maxHoriz) &&
      maxHoriz > 0 &&
      (outerMaxX - outerMinX > maxHoriz + 1e-4 || outerMaxZ - outerMinZ > maxHoriz + 1e-4)
    ) {
      errors.push(
        `Sculpture footprint exceeds the ${HUMAN_MAX_DRAW_SPAN_FEET}ft x ${HUMAN_MAX_DRAW_SPAN_FEET}ft (${HUMAN_MAX_DRAW_SPAN_METERS}m x ${HUMAN_MAX_DRAW_SPAN_METERS}m) maximum drawing bounds.`
      );
    }
  }

  return { errors, cleanVoxels };
}

export function validatePublishPayload(body) {
  const errors = [];
  let policyViolation = false;
  let policyReason = '';
  const rawTitle = String(body?.title || '');
  if (/[\r\n]/.test(rawTitle)) {
    errors.push('Title must be a single line.');
  }

  const titleCheck = sanitizeAndValidateText(rawTitle, {
    fieldLabel: 'Title',
    minLen: POLICY.titleMin,
    maxLen: POLICY.titleMax,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  const title = titleCheck.value;
  if (!titleCheck.ok) {
    errors.push(titleCheck.error);
    if (titleCheck.policyViolation) {
      policyViolation = true;
      policyReason = titleCheck.error;
    }
  }

  const descCheck = sanitizeAndValidateText(body?.description || '', {
    fieldLabel: 'Description',
    minLen: POLICY.descriptionMin,
    maxLen: POLICY.descriptionMax,
    maxWords: POLICY.descriptionMaxWords,
    singleLine: false,
    allowEmpty: false,
    allowUrls: false
  });
  const description = descCheck.value;
  if (!descCheck.ok) {
    errors.push(descCheck.error);
    if (descCheck.policyViolation && !policyViolation) {
      policyViolation = true;
      policyReason = descCheck.error;
    }
  }

  if (body?.termsAccepted !== true) {
    errors.push('You must accept the SPRAY.LAND Terms of Service and Virtual Land Rules.');
  }

  const hasCustomModel = Boolean(
    body?.catalogItemId ||
      body?.modelUrl ||
      body?.modelBase64 ||
      body?.modelData ||
      body?.model?.url ||
      body?.model?.catalogItemId
  );
  const rawVoxels = Array.isArray(body?.voxels) ? body.voxels : [];
  let cleanVoxels = [];
  if (hasCustomModel && rawVoxels.length > 0) {
    errors.push(
      '3D models and drawn artwork cannot be combined — they must be published as separate works.'
    );
  } else if (rawVoxels.length > 0 || !hasCustomModel) {
    const voxelValidation = sanitizeVoxels(body?.voxels);
    errors.push(...voxelValidation.errors);
    cleanVoxels = voxelValidation.cleanVoxels;
  }

  return {
    ok: errors.length === 0,
    errors,
    policyViolation,
    policyReason,
    title,
    description,
    cleanVoxels,
    hasCustomModel
  };
}

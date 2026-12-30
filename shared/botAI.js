import { BOT_DIFFICULTIES, clamp, normalizeAngle } from './constants.js';

/**
 * Racing-line AI controller targeting an apex lookahead point on the track spline.
 * Rubber-banding keeps packs exciting for 60-90s sprints.
 */
export function computeBotInput(bot, track, leaderProgress = 0, elapsedSec = 0) {
  const diff = BOT_DIFFICULTIES[bot.difficulty] || BOT_DIFFICULTIES[2];
  const n = track.points.length;

  // Dynamic lookahead distance scales with speed
  const lookSteps = Math.round(clamp(7 + bot.speed * 0.16, 7, 19));
  const targetIdx = (bot.trackIndex + lookSteps) % n;
  const targetPt = track.points[targetIdx];

  // Slight racing-line offset toward inside apex on tight curves
  const curveBias = clamp(targetPt.smoothCurvature * 190, -track.halfWidth * 0.58, track.halfWidth * 0.58);
  const laneSpread = ((bot.gridIndex % 3) - 1) * 1.4;
  let targetOffset = clamp(curveBias + laneSpread * 0.5, -track.halfWidth * 0.72, track.halfWidth * 0.72);

  // Smartly dodge upcoming track hurdles/hazards well in advance
  if (track.hazards && track.hazards.length) {
    for (const hz of track.hazards) {
      const ahead = (hz.index - bot.trackIndex + n) % n;
      if (ahead > 0 && ahead < 58) {
        const latDiff = Math.abs(targetOffset - hz.lat);
        if (latDiff < hz.radius + 3.2) {
          targetOffset = hz.lat >= 0
            ? clamp(hz.lat - (hz.radius + 4.6), -track.halfWidth * 0.76, track.halfWidth * 0.76)
            : clamp(hz.lat + (hz.radius + 4.6), -track.halfWidth * 0.76, track.halfWidth * 0.76);
        }
      }
    }
  }

  const tx = targetPt.x + targetPt.nx * targetOffset;
  const tz = targetPt.z + targetPt.nz * targetOffset;

  const desiredYaw = Math.atan2(tx - bot.x, tz - bot.z);
  const err = normalizeAngle(desiredYaw - bot.yaw);

  // Positive err means target is to the LEFT (since +yaw turns LEFT); our steer convention is -1 = left, +1 = right
  const steer = clamp(-err * 2.15, -1, 1);

  // Gentle rubber-banding keeps pack tight and dramatic
  const gap = leaderProgress - bot.totalProgress;
  const rubberBand = clamp(gap * 0.45, -0.06, 0.10);

  // Slow slightly for sharp upcoming hairpins
  const sharpCurve = Math.abs(targetPt.smoothCurvature) > 0.019;
  let throttle = clamp(diff.pace + rubberBand + Math.sin(elapsedSec * 0.9 + bot.gridIndex) * diff.mistake, 0.45, 1.0);
  let brake = 0;

  if (sharpCurve && bot.speed > 56) {
    throttle = 0.55;
    brake = 0.35;
  }

  // Trigger boost or Nitro on straighter exit sections
  const straightEnough = Math.abs(err) < 0.22 && Math.abs(targetPt.smoothCurvature) < 0.012;
  const boost = straightEnough && bot.boostCharge >= diff.boostThreshold;
  const nitro = straightEnough && bot.nitro >= 72 && gap > 0.04;

  return { steer, throttle, brake, boost, nitro };
}

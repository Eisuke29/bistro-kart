const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function vehicleBasis(yaw) {
  return {
    forward: { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) },
    right: { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) },
  };
}

export function steeringForTarget(yaw, position, target, gain = 1.55) {
  const { forward, right } = vehicleBasis(yaw);
  const dx = target[0] - position[0];
  const dz = target[2] - position[2];
  const localRight = dx * right.x + dz * right.z;
  const localForward = dx * forward.x + dz * forward.z;
  const angle = Math.atan2(localRight, localForward);
  return {
    localRight,
    localForward,
    steer: clamp(-angle * gain, -1, 1),
  };
}

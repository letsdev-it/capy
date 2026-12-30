import busyImage from './assets/busy.png';
import idleImage from './assets/idle.png';
import offlineImage from './assets/offline.png';
import retiredImage from './assets/retired.png';
import waitingForHumanImage from './assets/waiting-for-human.png';
import waitingForQuotaImage from './assets/waiting-for-quota.png';

const IMAGES: Record<string, string> = {
  provisioning: idleImage,
  error: waitingForQuotaImage,
  idle: idleImage,
  busy: busyImage,
  'waiting-for-human': waitingForHumanImage,
  'waiting-for-quota': waitingForQuotaImage,
  'waiting-for-retry': waitingForQuotaImage,
  offline: offlineImage,
  stopping: busyImage,
  retired: retiredImage,
};

/** The Capy's pose for its status. */
export function CapyAvatar({
  status,
  size = 40,
}: {
  status: string;
  size?: number;
}) {
  return (
    <img
      src={IMAGES[status.replace(/_/g, '-')] ?? offlineImage}
      alt=""
      width={size}
      height={size}
      style={{
        display: 'block',
        flex: 'none',
        imageRendering: 'pixelated',
        objectFit: 'contain',
      }}
    />
  );
}

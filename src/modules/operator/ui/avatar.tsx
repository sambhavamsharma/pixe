import { Check } from "lucide-react";

import { cn } from "@/lib/utils";
import { AVATARS, avatarSchema } from "../spec";
import styles from "./studio.module.css";

export function OperatorAvatar({ avatar, active = false, className }: { avatar?: string; active?: boolean; className?: string }) {
  const choice = avatarSchema.safeParse(avatar);
  return <span aria-hidden="true" className={cn(styles.avatar, className)} data-avatar={choice.success ? choice.data : "comet"} data-active={active || undefined}>
    <span className={styles.avatarShadow} />
    <span className={styles.avatarFigure}>
      <span className={styles.avatarFlair} />
      <span className={styles.avatarBody} />
      <span className={styles.avatarAccent} />
      <span className={styles.avatarFace} />
    </span>
  </span>;
}

export function AvatarPicker({ value, onChange }: { value?: string; onChange: (avatar: keyof typeof AVATARS) => void }) {
  const group = Object.entries(AVATARS) as [keyof typeof AVATARS, string][];
  return <fieldset className="min-w-0">
    <legend className="mb-2 text-sm font-medium">Operator avatar</legend>
    <div className={styles.avatarPicker}>
      {group.map(([avatar, name]) => <label key={avatar} className={styles.avatarChoice}>
        <input className="sr-only" name="operator-avatar" type="radio" checked={(value ?? "comet") === avatar} onChange={() => onChange(avatar)} />
        <OperatorAvatar avatar={avatar} />
        <span>{name}</span><Check aria-hidden="true" className={styles.avatarCheck} />
      </label>)}
    </div>
  </fieldset>;
}

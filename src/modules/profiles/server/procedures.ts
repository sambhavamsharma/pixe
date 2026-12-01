import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { LOCAL_AUTH } from "@/lib/auth";
import prisma from "@/lib/db";
import {
  chooseProfile,
  currentProfile,
  deleteProfileAndData,
  isDefaultProfile,
  listProfiles,
  newProfileUserId,
  pickColor,
  signOutProfile,
  validAvatar,
} from "@/lib/local-profiles";
import { baseProcedure, createTRPCRouter } from "@/trpc/init";

/**
 * The account menu in local mode - see src/lib/local-profiles.ts.
 *
 * Open procedures on purpose: choosing a profile is how you sign in, so it
 * has to work while signed out. Local mode only answers this computer
 * (src/middleware.ts), and every procedure refuses outside local mode, where
 * Clerk owns accounts.
 */

const localOnly = () => {
  if (!LOCAL_AUTH) throw new TRPCError({ code: "NOT_FOUND", message: "Profiles exist only in local mode." });
};

const view = (p: { id: string; name: string; color: string; avatar: string | null }) => ({
  id: p.id,
  name: p.name,
  color: p.color,
  avatar: p.avatar,
});

const avatarInput = z
  .string()
  .nullable()
  .optional()
  .refine((v) => validAvatar(v), "The picture must be a small PNG, JPEG or WebP image.");

export const profilesRouter = createTRPCRouter({
  current: baseProcedure.query(async () => {
    if (!LOCAL_AUTH) return { localMode: false as const, profile: null };
    const p = await currentProfile();
    if (!p) return { localMode: true as const, profile: null };
    return {
      localMode: true as const,
      profile: view(p),
      canDelete: !isDefaultProfile(p),
      projectCount: await prisma.project.count({ where: { userId: p.userId } }),
    };
  }),

  list: baseProcedure.query(async () => {
    localOnly();
    return (await listProfiles()).map(view);
  }),

  choose: baseProcedure.input(z.object({ id: z.string().min(1).max(64) })).mutation(async ({ input }) => {
    localOnly();
    const exists = await prisma.localProfile.findUnique({ where: { id: input.id }, select: { id: true } });
    if (!exists) throw new TRPCError({ code: "NOT_FOUND", message: "That profile no longer exists." });
    return view(await chooseProfile(input.id));
  }),

  signOut: baseProcedure.mutation(async () => {
    localOnly();
    await signOutProfile();
    return { ok: true };
  }),

  create: baseProcedure
    .input(z.object({ name: z.string().trim().min(1).max(40), avatar: avatarInput }))
    .mutation(async ({ input }) => {
      localOnly();
      const count = (await listProfiles()).length;
      if (count >= 12) throw new TRPCError({ code: "BAD_REQUEST", message: "That is the most profiles Pixe keeps (12)." });
      const created = await prisma.localProfile.create({
        data: { userId: newProfileUserId(), name: input.name, color: pickColor(count), avatar: input.avatar ?? null },
      });
      return view(await chooseProfile(created.id));
    }),

  /** Changes the profile you are using - never another one. */
  update: baseProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(40).optional(),
        color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
        avatar: avatarInput,
      }),
    )
    .mutation(async ({ input }) => {
      localOnly();
      const me = await currentProfile();
      if (!me) throw new TRPCError({ code: "UNAUTHORIZED", message: "Choose a profile first." });
      const updated = await prisma.localProfile.update({
        where: { id: me.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
        },
      });
      return view(updated);
    }),

  /**
   * Deletes the profile you are using, with its projects, settings and keys,
   * then signs out. Typing the name is the confirmation; the first profile
   * cannot be deleted.
   */
  remove: baseProcedure.input(z.object({ confirmName: z.string() })).mutation(async ({ input }) => {
    localOnly();
    const me = await currentProfile();
    if (!me) throw new TRPCError({ code: "UNAUTHORIZED", message: "Choose a profile first." });
    if (isDefaultProfile(me)) throw new TRPCError({ code: "BAD_REQUEST", message: "The first profile cannot be deleted." });
    if (input.confirmName.trim() !== me.name) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `Type "${me.name}" to confirm.` });
    }
    const { projects } = await deleteProfileAndData(me);
    await signOutProfile();
    return { projects };
  }),
});

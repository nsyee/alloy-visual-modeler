import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const modelSummary = z.object({
  id: z.number(),
  name: z.string(),
  updated_at: z.string(),
});

export const Actions = {
  listModels: defineAction({
    description: "Lists saved Alloy models, most recently updated first.",
    request: z.object({}),
    response: z.object({ models: z.array(modelSummary) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.models)
        .orderBy(desc(schema.models.updatedAt));
      return {
        models: rows.map((r) => ({
          id: r.id,
          name: r.name,
          updated_at: r.updatedAt.toISOString(),
        })),
      };
    },
  }),

  loadModel: defineAction({
    description: "Loads one saved Alloy model by id, returning its JSON data.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      name: z.string(),
      data: z.string(),
      updated_at: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.models)
        .where(eq(schema.models.id, args.id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("モデルが見つかりません");
      return {
        id: row.id,
        name: row.name,
        data: row.data,
        updated_at: row.updatedAt.toISOString(),
      };
    },
  }),

  saveModel: defineAction({
    description:
      "Saves an Alloy model (creates a new one, or updates when id is given) and returns its id.",
    request: z.object({
      id: z.number().int().positive().optional(),
      name: z.string().min(1).max(120),
      data: z.string().max(200000),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.id) {
        await db
          .update(schema.models)
          .set({ name: args.name, data: args.data, updatedAt: new Date() })
          .where(eq(schema.models.id, args.id));
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const result = await db
        .insert(schema.models)
        .values({ name: args.name, data: args.data })
        .returning({ id: schema.models.id });
      const inserted = result[0];
      if (!inserted) throw new Error("saveModel: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteModel: defineAction({
    description: "Deletes one saved Alloy model by id.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.models).where(eq(schema.models.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;

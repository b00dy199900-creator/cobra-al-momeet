import {
  getSessionCookieName,
  getSessionCookieOptions,
} from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import type { Request } from "express";
import {
  analyzeChart,
  chartAnalysisInput,
  chartFrameAnalysisInput,
  uploadAndAnalyzeChartFrame,
} from "./chart-analysis";

const anonymousFrameRequests = new Map<string, number>();
const ANONYMOUS_FRAME_COOLDOWN_MS = 55_000;

function getClientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const forwardedIp = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
  return (forwardedIp?.trim() || req.ip || "unknown").slice(0, 128);
}

const anonymousFrameProcedure = publicProcedure.use(({ ctx, next }) => {
  const key = getClientKey(ctx.req);
  const now = Date.now();
  const lastRequest = anonymousFrameRequests.get(key);
  if (lastRequest && now - lastRequest < ANONYMOUS_FRAME_COOLDOWN_MS) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "يمكن تحليل لقطة واحدة كل دقيقة." });
  }
  anonymousFrameRequests.set(key, now);
  for (const [storedKey, timestamp] of anonymousFrameRequests) {
    if (now - timestamp > ANONYMOUS_FRAME_COOLDOWN_MS * 2) anonymousFrameRequests.delete(storedKey);
  }
  return next();
});

export const appRouter = router({
  // if you need to use socket.io, read and register route in server/_core/index.ts, all api should start with '/api/' so that the gateway can route correctly
  system: systemRouter,
  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(getSessionCookieName(ctx.req), {
        ...cookieOptions,
        maxAge: -1,
      });
      return {
        success: true,
      } as const;
    }),
  }),

  analysis: router({
    analyze: protectedProcedure.input(chartAnalysisInput).mutation(({ input }) => analyzeChart(input)),
    analyzeFrame: anonymousFrameProcedure
      .input(chartFrameAnalysisInput)
      .mutation(({ input }) => uploadAndAnalyzeChartFrame(input)),
  }),

  // TODO: add feature routers here, e.g.
  // todo: router({
  //   list: protectedProcedure.query(({ ctx }) =>
  //     db.getUserTodos(ctx.user.id)
  //   ),
  // }),
});

export type AppRouter = typeof appRouter;

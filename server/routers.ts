import { getSessionCookieOptions } from "./_core/cookies";
import { COOKIE_NAME } from "../shared/const";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, router } from "./_core/trpc";
import { z } from "zod";
import { and, desc, eq, gt } from "drizzle-orm";
import { getDb } from "./db";
import { draws, tickets } from "../drizzle/schema";
import { createTicket, getTicketsByUser } from "./db-crud";
import { parseLotteryNumbers } from "./lottery-format";
import { paymentRouter } from "./routers/payment";
import { statisticsRouter } from "./routers/statistics";

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),

  // Payment 라우터 (월드코인 결제)
  payment: paymentRouter,

  // Statistics 라우터 (통계 분석)
  statistics: statisticsRouter,

  // Lottery 라우터
  lottery: router({
    // 번호 선택 및 응모
    submit: protectedProcedure
      .input(
        z.object({
          numbers: z
            .array(z.number().int().min(1).max(45))
            .length(6)
            .refine((numbers) => new Set(numbers).size === 6, {
              message: '번호는 중복될 수 없습니다.',
            }),
          walletAddress: z.string().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        try {
          const db = await getDb();
          if (!db) {
            throw new Error('Database not available');
          }

          const now = new Date();
          const activeDraw = await db
            .select()
            .from(draws)
            .where(
              and(eq(draws.status, 'active'), gt(draws.endTime, now)),
            )
            .orderBy(desc(draws.drawNumber))
            .limit(1);
          const draw = activeDraw[0];
          if (!draw) {
            throw new Error('현재 응모 가능한 회차가 없습니다.');
          }

          const normalizedNumbers = [...input.numbers].sort((a, b) => a - b);
          const created = await createTicket({
            userId: ctx.user.id,
            drawId: draw.id,
            numbers: normalizedNumbers.join(','),
            purchaseAmount: '0',
            purchaseCurrency: 'worldcoin',
            purchaseMethod: 'wallet',
            status: 'pending',
            walletAddress: input.walletAddress ?? ctx.user.walletAddress ?? undefined,
          });
          if (!created) {
            throw new Error('응모권 저장에 실패했습니다.');
          }

          console.log(`✅ 응모 접수: 사용자 ${ctx.user.id}, 회차 ${draw.drawNumber}, 응모권 ${created.id}`);
          return {
            success: true,
            message: '응모가 완료되었습니다.',
            ticketId: created.id,
            drawId: draw.id,
            drawNumber: draw.drawNumber,
            numbers: normalizedNumbers,
            timestamp: created.createdAt,
          };
        } catch (error) {
          console.error('Lottery submit error:', error);
          throw new Error('응모 중 오류가 발생했습니다.');
        }
      }),

    // 사용자의 응모 목록 조회
    list: protectedProcedure
      .input(
        z.object({
          limit: z.number().default(10),
          offset: z.number().default(0),
        })
      )
      .query(async ({ ctx, input }) => {
        try {
          const db = await getDb();
          if (!db) {
            throw new Error('Database not available');
          }

          console.log(`📋 응모 목록 조회: 사용자 ${ctx.user.id}`);
          const userTickets = await getTicketsByUser(ctx.user.id);
          return userTickets.slice(input.offset, input.offset + input.limit).map((ticket) => ({
            ...ticket,
            numbers: parseLotteryNumbers(ticket.numbers),
          }));
        } catch (error) {
          console.error('Lottery list error:', error);
          throw new Error('응모 목록 조회 중 오류가 발생했습니다.');
        }
      }),

    // 응모 상세 조회
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        try {
          const db = await getDb();
          if (!db) {
            throw new Error('Database not available');
          }

          console.log(`🔍 응모 상세 조회: ID ${input.id}, 사용자 ${ctx.user.id}`);
          const result = await db
            .select()
            .from(tickets)
            .where(and(eq(tickets.id, input.id), eq(tickets.userId, ctx.user.id)))
            .limit(1);
          const ticket = result[0];
          if (!ticket) {
            throw new Error('응모권을 찾을 수 없습니다.');
          }
          return {
            ...ticket,
            numbers: parseLotteryNumbers(ticket.numbers),
          };
        } catch (error) {
          console.error('Lottery get error:', error);
          throw new Error('응모 상세 조회 중 오류가 발생했습니다.');
        }
      }),
  }),
});

export type AppRouter = typeof appRouter;

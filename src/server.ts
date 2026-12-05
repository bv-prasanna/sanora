import "dotenv/config";
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Prisma, PrismaClient, UserRole, ProjectStatus, LedgerType, LedgerStatus, EstimateStatus, EstimateCustomerDecision, PurchaseOrderStatus, LabourRecordStatus, ProjectUpdateCategory, ProjectDocumentCategory, ProjectDocumentStatus, TopUpRequestStatus, ProjectMilestoneStatus, ProjectTaskStatus, ProjectTaskPriority, ProjectInspectionCategory, ProjectInspectionStatus, InspectionCheckResult, NotificationType, LeadStatus, ScopeChangeStatus, ScopeChangeCustomerDecision, PropertyCategory, PropertyOfferingStatus, PropertyUnitStatus, PropertyAreaUnit, PropertySchemePlanType, PropertySchemeStatus, PropertySchemeLineType, PropertySchemeFrequency, BranchStatus, BranchMembershipStatus, BranchPartnerAgreementStatus, BranchBusinessType, BranchShareRuleStatus, BranchAttributionSource, BranchPartnerAllocationMethod, BranchShareCalculationBase } from "@prisma/client";
import { z, ZodError } from "zod";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { calculateProjectBalance, type PostedLedgerLine } from "./domain/ledger-balance.js";
import { calculateWeightedProgress } from "./domain/weighted-progress.js";
import { validateScopeChangeReview, validateCustomerScopeDecision } from "./domain/scope-change.js";
import { isMakerCheckerValid } from "./domain/separation-of-duties.js";
import { scanDocumentWithClamAV } from "./security/document-scanner.js";
import { hasSanoraPermission, redactAuditMetadata, estimateProjectTotal, validateProjectTransition, validateTaskTransition, validateMilestoneTransition } from "./skeleton/policies.mjs";

const prisma = new PrismaClient();
const app = express();
const port = Number(process.env.PORT || 4000);
if (process.env.NODE_ENV === "production" && process.env.TRUST_PROXY_HOPS === undefined) throw new Error("TRUST_PROXY_HOPS must be explicitly configured in production.");
if (process.env.NODE_ENV === "production" && !process.env.CORS_ORIGIN) throw new Error("CORS_ORIGIN must be explicitly configured in production.");
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? "1");
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
app.set("trust proxy", trustProxyHops);
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32 || /^(replace|change|example|development)/i.test(jwtSecret)) throw new Error("JWT_SECRET must be a non-placeholder value with at least 32 characters.");
const jwtIssuer = "sanora-api";
const jwtAudience = "sanora-client";

app.disable("x-powered-by");
// Propagate a bounded correlation ID through every response without trusting arbitrary header contents.
app.use((req, res, next) => {
  const supplied = req.header("x-correlation-id") || "";
  const correlationId = /^[A-Za-z0-9._:-]{1,100}$/.test(supplied) ? supplied : randomUUID();
  res.setHeader("X-Correlation-ID", correlationId);
  res.locals.correlationId = correlationId;
  next();
});
app.use(helmet());
app.use(cors({ origin: (process.env.CORS_ORIGIN || "http://localhost:5173").split(",").map(s => s.trim()), credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 120, skip: () => process.env.NODE_ENV === "test", standardHeaders: "draft-8", legacyHeaders: false }));
app.use("/api", (_req, res, next) => { res.setHeader("Cache-Control", "no-store, private"); next(); });

type AuthUser = { id: string; email: string; role: UserRole; sessionId: string };
type AuthedRequest = Request & { user?: AuthUser };
const routeParam = (req: Request, key: string): string => { const value = req.params[key]; if (typeof value !== "string") throw Object.assign(new Error("Invalid route parameter."), { status: 400, code: "INVALID_ROUTE_PARAMETER" }); return value; };
const asyncRoute = (fn: (req: AuthedRequest, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthedRequest, res)).catch(next);

async function authenticate(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Please sign in to continue." }, correlationId: res.locals.correlationId });
  let claims: jwt.JwtPayload;
  try {
    const decoded = jwt.verify(token, jwtSecret!, {
      algorithms: ["HS256"], issuer: jwtIssuer, audience: jwtAudience
    });
    if (typeof decoded === "string" || typeof decoded.sub !== "string" || !decoded.sub ||
        typeof decoded.jti !== "string" || !decoded.jti) throw new Error("Invalid session claims");
    claims = decoded;
  } catch {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Your session is invalid or expired. Please sign in again." }, correlationId: res.locals.correlationId });
  }
  // Require a live server-side session so a stolen or logged-out JWT can be revoked immediately.
  const session = await prisma.authSession.findFirst({
    where: { id: claims.jti!, userId: claims.sub!, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, userId: true }
  });
  if (!session) return res.status(401).json({ error: { code: "SESSION_REVOKED", message: "Your session is no longer active. Please sign in again." }, correlationId: res.locals.correlationId });
  // Refresh account state and role on every request so deactivation and role changes take effect immediately.
  const currentUser = await prisma.user.findUnique({
    where: { id: claims.sub! },
    select: { id: true, email: true, role: true, active: true }
  });
  if (!currentUser?.active) {
    await prisma.authSession.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "This account is not active. Please contact Sanora support." }, correlationId: res.locals.correlationId });
  }
  req.user = { id: currentUser.id, email: currentUser.email, role: currentUser.role, sessionId: session.id };
  return next();
}
const allow = (...roles: UserRole[]) => (req: AuthedRequest, res: Response, next: NextFunction) => {
  if (!req.user || !roles.includes(req.user.role) || !hasSanoraPermission([req.user.role], "edit")) return res.status(403).json({ error: { code: "ACCESS_DENIED", message: "You do not have permission to perform this action." } });
  next();
};
const requireRole = (...roles: UserRole[]) => (req: AuthedRequest, res: Response, next: NextFunction) => {
  if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: { code: "ACCESS_DENIED", message: "You do not have permission to perform this action." } });
  next();
};
const allowView = (...roles: UserRole[]) => (req: AuthedRequest, res: Response, next: NextFunction) => {
  if (!req.user || !roles.includes(req.user.role) || !hasSanoraPermission([req.user.role], "view")) return res.status(403).json({ error: { code: "ACCESS_DENIED", message: "You do not have permission to view this information." } });
  next();
};
const staffRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.SALES, UserRole.SITE_ENGINEER, UserRole.PROCUREMENT, UserRole.FINANCE];
const expenseRoles: UserRole[] = staffRoles.filter(role => role !== UserRole.SALES);
const financeRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.FINANCE];
const projectWideViewRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.FINANCE, UserRole.AUDITOR];
const projectWideEditRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.FINANCE];
const projectAccess = async (user: AuthUser, projectId: string, requiredAccess: "VIEW" | "UPDATE" | "MANAGE" = "VIEW") => {
  if (projectWideEditRoles.includes(user.role)) return true;
  if (requiredAccess === "VIEW" && projectWideViewRoles.includes(user.role)) return true;
  const [member, project] = await Promise.all([
    prisma.projectMember.findFirst({ where: { projectId, userId: user.id }, select: { access: true } }),
    prisma.project.findUnique({ where: { id: projectId }, select: { customerId: true, createdById: true, branchId: true } })
  ]);
  if (!project) return false;
  // Branch managers and partners are constrained to active branch assignments.
  if (user.role === UserRole.BRANCH_MANAGER || user.role === UserRole.BRANCH_PARTNER) {
    if (!project.branchId) return false;
    const membership = await prisma.branchMembership.findFirst({
      where: { branchId: project.branchId, userId: user.id, status: BranchMembershipStatus.ACTIVE, branch: { status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } },
      select: { id: true }
    });
    if (!membership) return false;
    if (user.role === UserRole.BRANCH_MANAGER) return true;
    if (requiredAccess !== "VIEW") return false;
    const agreement = await prisma.branchPartnerAgreement.findFirst({
      where: {
        branchId: project.branchId, userId: user.id, status: BranchPartnerAgreementStatus.ACTIVE,
        startDate: { lte: new Date() },
        OR: [{ endDate: null }, { endDate: { gt: new Date() } }]
      },
      select: { id: true }
    });
    return Boolean(agreement);
  }
  if (project.createdById === user.id) return true;
  if (project.customerId === user.id) return requiredAccess === "VIEW";
  if (!member) return false;
  if (requiredAccess === "VIEW") return true;
  if (requiredAccess === "UPDATE") return member.access === "UPDATE" || member.access === "MANAGE";
  return member.access === "MANAGE";
};

const branchAdminRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS];
const branchGlobalReadRoles: UserRole[] = [...branchAdminRoles, UserRole.FINANCE, UserRole.AUDITOR];
const branchReadRoles: UserRole[] = [...branchGlobalReadRoles, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER];

async function userBranchIds(user: AuthUser): Promise<string[]> {
  const memberships = await prisma.branchMembership.findMany({
    where: { userId: user.id, status: BranchMembershipStatus.ACTIVE, branch: { status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } },
    select: { branchId: true }
  });
  if (user.role === UserRole.BRANCH_MANAGER) return memberships.map(item => item.branchId);
  if (user.role === UserRole.BRANCH_PARTNER) {
    const agreements = await prisma.branchPartnerAgreement.findMany({
      where: {
        userId: user.id, status: BranchPartnerAgreementStatus.ACTIVE,
        startDate: { lte: new Date() },
        OR: [{ endDate: null }, { endDate: { gt: new Date() } }]
      },
      select: { branchId: true }
    });
    const active = new Set(agreements.map(item => item.branchId));
    return memberships.map(item => item.branchId).filter(branchId => active.has(branchId));
  }
  return [];
}

app.get("/api/branch-candidates", authenticate, allow(...branchAdminRoles), asyncRoute(async (_req, res) => {
  const candidates = await prisma.user.findMany({
    where: {
      active: true,
      role: { in: [UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.SALES, UserRole.FRONT_DESK, UserRole.SITE_ENGINEER, UserRole.PROCUREMENT, UserRole.FINANCE] }
    },
    select: { id: true, name: true, email: true, role: true },
    orderBy: [{ name: "asc" }, { email: "asc" }],
    take: 250
  });
  return res.json({ candidates });
}));

app.get("/api/branch-attribution-candidates", authenticate, allow(...branchAdminRoles), asyncRoute(async (_req, res) => {
  const [projects, leads] = await Promise.all([
    prisma.project.findMany({
      where: { branchId: null },
      select: { id: true, code: true, name: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 200
    }),
    prisma.lead.findMany({
      where: { branchId: null },
      select: { id: true, name: true, interest: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 200
    })
  ]);
  return res.json({ projects, leads });
}));

app.get("/api/branches", authenticate, asyncRoute(async (req, res) => {
  if (!branchReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ACCESS_DENIED", message: "You do not have permission to view branches." } });
  const branchIds = branchGlobalReadRoles.includes(req.user!.role) ? null : await userBranchIds(req.user!);
  const branches = await prisma.branch.findMany({
    where: { ...(branchIds ? { id: { in: branchIds } } : {}), status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] },
    orderBy: [{ city: "asc" }, { name: "asc" }],
    include: { _count: { select: { projects: true, memberships: true } } }
  });
  return res.json({ branches });
}));

app.get("/api/branches/:id", authenticate, asyncRoute(async (req, res) => {
  if (!branchReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ACCESS_DENIED", message: "You do not have permission to view branches." } });
  const id = routeParam(req, "id");
  if (!branchGlobalReadRoles.includes(req.user!.role) && !(await userBranchIds(req.user!)).includes(id)) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  const branchRecord = await prisma.branch.findUnique({
    where: { id },
    include: { _count: { select: { projects: true, leads: true, memberships: true, partnerAgreements: true, shareRules: true } } }
  });
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  return res.json({ branch: branchRecord });
}));

app.get("/api/branches/:id/attributions", authenticate, allow(...branchAdminRoles, UserRole.BRANCH_MANAGER), asyncRoute(async (req, res) => {
  const branchId = routeParam(req, "id");
  if (!branchGlobalReadRoles.includes(req.user!.role) && !(await userBranchIds(req.user!)).includes(branchId)) {
    return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  }
  const records = await prisma.branchAttribution.findMany({
    where: { branchId },
    orderBy: [{ sourceType: "asc" }, { createdAt: "desc" }],
    include: { assignedBy: { select: { id: true, name: true } } }
  });
  const projectIds = records.filter(record => record.sourceType === BranchAttributionSource.PROJECT).map(record => record.sourceId);
  const leadIds = records.filter(record => record.sourceType === BranchAttributionSource.LEAD).map(record => record.sourceId);
  const [projects, leads] = await Promise.all([
    projectIds.length ? prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, code: true, name: true, status: true } }) : Promise.resolve([]),
    leadIds.length ? prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, name: true, interest: true, status: true, createdAt: true } }) : Promise.resolve([])
  ]);
  const projectById = new Map(projects.map(project => [project.id, project]));
  const leadById = new Map(leads.map(lead => [lead.id, lead]));
  const attributions = records.map(record => ({
    ...record,
    source: record.sourceType === BranchAttributionSource.PROJECT
      ? projectById.get(record.sourceId) ?? null
      : leadById.get(record.sourceId) ?? null
  }));
  return res.json({ attributions });
}));

app.get("/api/branches/:id/members", authenticate, asyncRoute(async (req, res) => {
  if (!branchReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ACCESS_DENIED", message: "You do not have permission to view branch members." } });
  const branchId = routeParam(req, "id");
  if (!branchGlobalReadRoles.includes(req.user!.role) && !(await userBranchIds(req.user!)).includes(branchId)) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  const memberships = await prisma.branchMembership.findMany({
    where: { branchId, ...(req.user!.role === UserRole.BRANCH_PARTNER ? { userId: req.user!.id } : {}) },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }],
    include: { user: { select: { id: true, name: true, email: true, role: true, active: true } } }
  });
  return res.json({ memberships });
}));

app.get("/api/branches/:id/partner-agreements", authenticate, asyncRoute(async (req, res) => {
  if (!branchReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ACCESS_DENIED", message: "You do not have permission to view partner agreements." } });
  const branchId = routeParam(req, "id");
  if (!branchGlobalReadRoles.includes(req.user!.role) && !(await userBranchIds(req.user!)).includes(branchId)) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  const agreements = await prisma.branchPartnerAgreement.findMany({
    where: { branchId, ...(req.user!.role === UserRole.BRANCH_PARTNER ? { userId: req.user!.id } : {}) },
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    include: { partner: { select: { id: true, name: true, email: true, phone: true, role: true } }, createdBy: { select: { id: true, name: true } }, reviewedBy: { select: { id: true, name: true } } }
  });
  return res.json({ agreements });
}));

app.get("/api/branches/:id/share-rules", authenticate, asyncRoute(async (req, res) => {
  if (!branchReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ACCESS_DENIED", message: "You do not have permission to view share rules." } });
  const branchId = routeParam(req, "id");
  if (!branchGlobalReadRoles.includes(req.user!.role) && !(await userBranchIds(req.user!)).includes(branchId)) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  const rules = await prisma.branchShareRule.findMany({
    where: { branchId, ...(branchGlobalReadRoles.includes(req.user!.role) ? {} : { status: BranchShareRuleStatus.APPROVED }) },
    orderBy: [{ businessType: "asc" }, { effectiveFrom: "desc" }],
    include: { createdBy: { select: { id: true, name: true } }, approvedBy: { select: { id: true, name: true } } }
  });
  return res.json({ rules });
}));

app.post("/api/branches", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const body = z.object({
    code: z.string().trim().min(2).max(24).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/),
    name: z.string().trim().min(2).max(120),
    address: z.string().trim().max(300).optional(),
    locality: z.string().trim().max(120).optional(),
    city: z.string().trim().min(2).max(100),
    state: z.string().trim().min(2).max(100),
    country: z.string().trim().min(2).max(80).default("India"),
    contactName: z.string().trim().max(120).optional(),
    contactPhone: z.string().trim().max(24).optional(),
    contactEmail: z.string().trim().email().max(254).optional(),
    serviceTerritories: z.array(z.string().trim().min(2).max(100)).max(100).default([]),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional()
  }).superRefine((value, ctx) => {
    const start = value.startDate ? new Date(value.startDate) : new Date();
    if (value.endDate && new Date(value.endDate) <= start) ctx.addIssue({ code: "custom", message: "Branch end date must be after its start date.", path: ["endDate"] });
  }).parse(req.body);
  const branchRecord = await prisma.$transaction(async tx => {
    const created = await tx.branch.create({ data: { ...body, startDate: body.startDate ? new Date(body.startDate) : undefined, endDate: body.endDate ? new Date(body.endDate) : null } });
    await audit(tx, req.user!.id, "BRANCH_CREATED", "Branch", created.id, { code: created.code, city: created.city });
    return created;
  });
  return res.status(201).json({ branch: branchRecord, message: "Branch created." });
}));

app.patch("/api/branches/:id", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    address: z.string().trim().max(300).nullable().optional(),
    locality: z.string().trim().max(120).nullable().optional(),
    city: z.string().trim().min(2).max(100).optional(),
    state: z.string().trim().min(2).max(100).optional(),
    country: z.string().trim().min(2).max(80).optional(),
    contactName: z.string().trim().max(120).nullable().optional(),
    contactPhone: z.string().trim().max(24).nullable().optional(),
    contactEmail: z.string().trim().email().max(254).nullable().optional(),
    serviceTerritories: z.array(z.string().trim().min(2).max(100)).max(100).optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().nullable().optional(),
    status: z.nativeEnum(BranchStatus).optional()
  }).parse(req.body);
  if (!Object.keys(body).length) return res.status(400).json({ error: { code: "EMPTY_BRANCH_UPDATE", message: "Provide at least one branch field to update." } });
  const current = await prisma.branch.findUnique({ where: { id } });
  if (!current) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Branch was not found." } });
  const nextStart = body.startDate ? new Date(body.startDate) : current.startDate;
  const nextEnd = body.endDate === undefined ? current.endDate : body.endDate ? new Date(body.endDate) : null;
  if (nextEnd && nextEnd <= nextStart) return res.status(400).json({ error: { code: "INVALID_BRANCH_DATES", message: "Branch end date must be after its start date." } });
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.branch.update({ where: { id }, data: { ...body, startDate: body.startDate ? new Date(body.startDate) : undefined, endDate: body.endDate ? new Date(body.endDate) : body.endDate } });
    await audit(tx, req.user!.id, "BRANCH_UPDATED", "Branch", id, { changes: Object.keys(body), status: saved.status });
    return saved;
  });
  return res.json({ branch: updated, message: "Branch updated." });
}));

app.post("/api/branches/:id/members", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const branchId = routeParam(req, "id");
  const body = z.object({ userId: z.string().uuid() }).parse(req.body);
  const [branchRecord, memberUser] = await Promise.all([
    prisma.branch.findFirst({ where: { id: branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } }),
    prisma.user.findFirst({ where: { id: body.userId, active: true, role: { in: [UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.SALES, UserRole.FRONT_DESK, UserRole.SITE_ENGINEER, UserRole.PROCUREMENT, UserRole.FINANCE] } }, select: { id: true, name: true, role: true } })
  ]);
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Active branch was not found." } });
  if (!memberUser) return res.status(400).json({ error: { code: "INVALID_BRANCH_MEMBER", message: "Select an active branch manager, partner or branch operations user." } });
  const membership = await prisma.$transaction(async tx => {
    const saved = await tx.branchMembership.upsert({
      where: { branchId_userId: { branchId, userId: memberUser.id } },
      create: { branchId, userId: memberUser.id, status: BranchMembershipStatus.ACTIVE },
      update: { status: BranchMembershipStatus.ACTIVE }
    });
    await audit(tx, req.user!.id, "BRANCH_MEMBER_ASSIGNED", "BranchMembership", saved.id, { branchId, userId: memberUser.id, role: memberUser.role });
    return saved;
  });
  return res.status(201).json({ membership, user: memberUser, message: "Branch member assigned." });
}));

app.delete("/api/branches/:id/members/:userId", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const branchId = routeParam(req, "id");
  const userId = routeParam(req, "userId");
  const membership = await prisma.branchMembership.findUnique({ where: { branchId_userId: { branchId, userId } } });
  if (!membership) return res.status(404).json({ error: { code: "BRANCH_MEMBERSHIP_NOT_FOUND", message: "Branch membership was not found." } });
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.branchMembership.update({ where: { id: membership.id }, data: { status: BranchMembershipStatus.INACTIVE } });
    await audit(tx, req.user!.id, "BRANCH_MEMBER_REVOKED", "BranchMembership", saved.id, { branchId, userId });
    return saved;
  });
  return res.json({ membership: updated, message: "Branch membership revoked. Branch-scoped access is no longer available." });
}));

app.post("/api/branches/:id/partner-agreements", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const branchId = routeParam(req, "id");
  const body = z.object({
    userId: z.string().uuid(),
    startDate: z.string().datetime(),
    endDate: z.string().datetime().optional(),
    participationWeightBps: z.number().int().min(0).max(10000).default(10000),
    participationRole: z.string().trim().max(60).optional(),
    agreementReference: z.string().trim().max(120).optional(),
    notes: z.string().trim().max(2000).optional()
  }).superRefine((value, ctx) => {
    if (value.endDate && new Date(value.endDate) <= new Date(value.startDate)) ctx.addIssue({ code: "custom", message: "Agreement end date must be after its start date.", path: ["endDate"] });
  }).parse(req.body);
  const [branchRecord, partner] = await Promise.all([
    prisma.branch.findFirst({ where: { id: branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } }),
    prisma.user.findFirst({ where: { id: body.userId, role: UserRole.BRANCH_PARTNER, active: true }, select: { id: true } })
  ]);
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Active branch was not found." } });
  if (!partner) return res.status(400).json({ error: { code: "BRANCH_PARTNER_REQUIRED", message: "Select an active user with the Branch Partner role." } });
  const agreement = await prisma.$transaction(async tx => {
    const created = await tx.branchPartnerAgreement.create({
      data: { branchId, userId: partner.id, startDate: new Date(body.startDate), endDate: body.endDate ? new Date(body.endDate) : null, participationWeightBps: body.participationWeightBps, participationRole: body.participationRole, agreementReference: body.agreementReference, notes: body.notes, createdById: req.user!.id }
    });
    await tx.branchMembership.upsert({
      where: { branchId_userId: { branchId, userId: partner.id } },
      create: { branchId, userId: partner.id, status: BranchMembershipStatus.ACTIVE },
      update: { status: BranchMembershipStatus.ACTIVE }
    });
    await audit(tx, req.user!.id, "BRANCH_PARTNER_AGREEMENT_CREATED", "BranchPartnerAgreement", created.id, { branchId, userId: partner.id, status: created.status });
    return created;
  });
  return res.status(201).json({ agreement, message: "Partner agreement created in draft. A different authorised reviewer must approve it before it becomes active." });
}));

app.post("/api/branch-partner-agreements/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const agreement = await prisma.branchPartnerAgreement.findUnique({ where: { id } });
  if (!agreement) return res.status(404).json({ error: { code: "BRANCH_AGREEMENT_NOT_FOUND", message: "Partner agreement was not found." } });
  if (agreement.status !== BranchPartnerAgreementStatus.DRAFT) return res.status(409).json({ error: { code: "BRANCH_AGREEMENT_ALREADY_REVIEWED", message: "Only draft agreements can be approved." } });
  if (!isMakerCheckerValid(agreement.createdById, req.user!.id)) return res.status(403).json({ error: { code: "MAKER_CHECKER_VIOLATION", message: "The agreement creator cannot approve their own agreement." } });
  if (agreement.endDate && agreement.endDate <= new Date()) return res.status(409).json({ error: { code: "BRANCH_AGREEMENT_EXPIRED", message: "An expired agreement cannot be activated." } });
  try {
    const updated = await prisma.$transaction(async tx => {
      const current = await tx.branchPartnerAgreement.findUnique({ where: { id } });
      if (!current || current.status !== BranchPartnerAgreementStatus.DRAFT) throw Object.assign(new Error("Only draft agreements can be approved."), { status: 409, code: "BRANCH_AGREEMENT_ALREADY_REVIEWED" });
      const branchRecord = await tx.branch.findFirst({ where: { id: current.branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] }, select: { id: true } });
      const partner = await tx.user.findFirst({ where: { id: current.userId, active: true, role: UserRole.BRANCH_PARTNER }, select: { id: true } });
      if (!branchRecord || !partner) throw Object.assign(new Error("The branch or partner account is no longer active."), { status: 409, code: "BRANCH_PARTNER_NOT_ACTIVE" });
      const overlapping = await tx.branchPartnerAgreement.findFirst({
        where: {
          id: { not: id }, branchId: current.branchId, userId: current.userId,
          status: BranchPartnerAgreementStatus.ACTIVE,
          startDate: { lte: current.endDate ?? new Date("9999-12-31T00:00:00.000Z") },
          OR: [{ endDate: null }, { endDate: { gt: current.startDate } }]
        }
      });
      if (overlapping) throw Object.assign(new Error("An active agreement already overlaps this partner and branch period."), { status: 409, code: "BRANCH_AGREEMENT_OVERLAP" });
      const saved = await tx.branchPartnerAgreement.update({ where: { id }, data: { status: BranchPartnerAgreementStatus.ACTIVE, reviewedById: req.user!.id, reviewedAt: new Date() } });
      await audit(tx, req.user!.id, "BRANCH_PARTNER_AGREEMENT_APPROVED", "BranchPartnerAgreement", id, { branchId: current.branchId, userId: current.userId });
      return saved;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json({ agreement: updated, message: "Branch partner agreement approved." });
  } catch (error) {
    if ((error as { code?: string }).code === "P2034") return res.status(409).json({ error: { code: "BRANCH_AGREEMENT_CONCURRENT_CHANGE", message: "The agreement changed during approval. Refresh and retry." } });
    throw error;
  }
}));

app.post("/api/branch-partner-agreements/:id/suspend", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ reason: z.string().trim().min(10).max(1000) }).parse(req.body);
  const agreement = await prisma.branchPartnerAgreement.findUnique({ where: { id } });
  if (!agreement) return res.status(404).json({ error: { code: "BRANCH_AGREEMENT_NOT_FOUND", message: "Partner agreement was not found." } });
  if (agreement.status !== BranchPartnerAgreementStatus.ACTIVE) return res.status(409).json({ error: { code: "BRANCH_AGREEMENT_NOT_ACTIVE", message: "Only active agreements can be suspended." } });
  if (!isMakerCheckerValid(agreement.createdById, req.user!.id)) return res.status(403).json({ error: { code: "MAKER_CHECKER_VIOLATION", message: "The agreement creator cannot suspend their own agreement." } });
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.branchPartnerAgreement.update({ where: { id }, data: { status: BranchPartnerAgreementStatus.SUSPENDED, statusChangedById: req.user!.id, statusChangedAt: new Date(), statusReason: body.reason } });
    await audit(tx, req.user!.id, "BRANCH_PARTNER_AGREEMENT_SUSPENDED", "BranchPartnerAgreement", id, { branchId: agreement.branchId, userId: agreement.userId, reason: body.reason });
    return saved;
  });
  return res.json({ agreement: updated, message: "Partner agreement suspended. Branch partner access has been revoked." });
}));

app.post("/api/branch-partner-agreements/:id/terminate", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ reason: z.string().trim().min(10).max(1000) }).parse(req.body);
  const agreement = await prisma.branchPartnerAgreement.findUnique({ where: { id } });
  if (!agreement) return res.status(404).json({ error: { code: "BRANCH_AGREEMENT_NOT_FOUND", message: "Partner agreement was not found." } });
  if (agreement.status !== BranchPartnerAgreementStatus.ACTIVE && agreement.status !== BranchPartnerAgreementStatus.SUSPENDED) return res.status(409).json({ error: { code: "BRANCH_AGREEMENT_NOT_TERMINABLE", message: "Only active or suspended agreements can be terminated." } });
  if (!isMakerCheckerValid(agreement.createdById, req.user!.id)) return res.status(403).json({ error: { code: "MAKER_CHECKER_VIOLATION", message: "The agreement creator cannot terminate their own agreement." } });
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.branchPartnerAgreement.update({ where: { id }, data: { status: BranchPartnerAgreementStatus.TERMINATED, statusChangedById: req.user!.id, statusChangedAt: new Date(), statusReason: body.reason } });
    await audit(tx, req.user!.id, "BRANCH_PARTNER_AGREEMENT_TERMINATED", "BranchPartnerAgreement", id, { branchId: agreement.branchId, userId: agreement.userId, reason: body.reason });
    return saved;
  });
  return res.json({ agreement: updated, message: "Partner agreement terminated. Branch partner access has been revoked." });
}));

app.post("/api/branches/:id/share-rules", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const branchId = routeParam(req, "id");
  const body = z.object({
    businessType: z.nativeEnum(BranchBusinessType),
    rateBasisPoints: z.number().int().min(0).max(10000),
    calculationBase: z.nativeEnum(BranchShareCalculationBase).default("ELIGIBLE_COLLECTED_AMOUNT"),
    allocationMethod: z.nativeEnum(BranchPartnerAllocationMethod).default("EQUAL_SPLIT"),
    capAmount: z.number().positive().max(1_000_000_000_000).optional(),
    floorAmount: z.number().nonnegative().max(1_000_000_000_000).optional(),
    excludeTaxes: z.boolean().default(true),
    excludeDiscounts: z.boolean().default(true),
    excludeRefunds: z.boolean().default(true),
    excludePassThroughExpenses: z.boolean().default(true),
    excludeMaterialLabourCosts: z.boolean().default(true),
    excludeFinanceCharges: z.boolean().default(true),
    excludeReferralRewards: z.boolean().default(true),
    roundingScale: z.number().int().min(0).max(4).default(2),
    eligibleMilestones: z.array(z.string().trim().min(2).max(80)).max(20).default([]),
    effectiveFrom: z.string().datetime(),
    effectiveTo: z.string().datetime().optional(),
    notes: z.string().trim().max(1000).optional()
  }).superRefine((value, ctx) => {
    if (value.effectiveTo && new Date(value.effectiveTo) <= new Date(value.effectiveFrom)) ctx.addIssue({ code: "custom", message: "Effective end must be after effective start.", path: ["effectiveTo"] });
    if (value.capAmount !== undefined && value.floorAmount !== undefined && value.floorAmount > value.capAmount) ctx.addIssue({ code: "custom", message: "Floor amount cannot exceed cap amount.", path: ["floorAmount"] });
  }).parse(req.body);
  const branchRecord = await prisma.branch.findFirst({ where: { id: branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } });
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Active branch was not found." } });
  let rule: Awaited<ReturnType<typeof prisma.branchShareRule.create>>;
  try {
    rule = await prisma.$transaction(async tx => {
      const latest = await tx.branchShareRule.aggregate({ where: { branchId, businessType: body.businessType }, _max: { version: true } });
      const version = (latest._max.version ?? 0) + 1;
      const created = await tx.branchShareRule.create({ data: {
        branchId, businessType: body.businessType, version, rateBasisPoints: body.rateBasisPoints,
        calculationBase: body.calculationBase, allocationMethod: body.allocationMethod,
        capAmount: body.capAmount === undefined ? null : new Prisma.Decimal(body.capAmount),
        floorAmount: body.floorAmount === undefined ? null : new Prisma.Decimal(body.floorAmount),
        excludeTaxes: body.excludeTaxes, excludeDiscounts: body.excludeDiscounts, excludeRefunds: body.excludeRefunds,
        excludePassThroughExpenses: body.excludePassThroughExpenses, excludeMaterialLabourCosts: body.excludeMaterialLabourCosts,
        excludeFinanceCharges: body.excludeFinanceCharges, excludeReferralRewards: body.excludeReferralRewards,
        roundingScale: body.roundingScale, eligibleMilestones: body.eligibleMilestones,
        effectiveFrom: new Date(body.effectiveFrom), effectiveTo: body.effectiveTo ? new Date(body.effectiveTo) : null,
        notes: body.notes, createdById: req.user!.id
      } });
      await audit(tx, req.user!.id, "BRANCH_SHARE_RULE_CREATED", "BranchShareRule", created.id, { branchId, businessType: created.businessType, version: created.version, rateBasisPoints: created.rateBasisPoints });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if ((error as { code?: string }).code === "P2034" || (error as { code?: string }).code === "P2002") return res.status(409).json({ error: { code: "BRANCH_SHARE_RULE_VERSION_CONFLICT", message: "A share rule version was created concurrently. Refresh and retry." } });
    throw error;
  }
  return res.status(201).json({ rule, message: "Share rule created in draft. A different director or super admin must approve it." });
}));

app.post("/api/branch-share-rules/:id/preview", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({
    baseAmount: z.number().nonnegative().max(1_000_000_000_000),
    taxAmount: z.number().nonnegative().default(0),
    discountAmount: z.number().nonnegative().default(0),
    refundAmount: z.number().nonnegative().default(0),
    passThroughExpenseAmount: z.number().nonnegative().default(0),
    materialLabourCostAmount: z.number().nonnegative().default(0),
    financeChargeAmount: z.number().nonnegative().default(0),
    referralRewardAmount: z.number().nonnegative().default(0)
  }).parse(req.body);
  const rule = await prisma.branchShareRule.findUnique({ where: { id } });
  if (!rule) return res.status(404).json({ error: { code: "BRANCH_SHARE_RULE_NOT_FOUND", message: "Branch share rule was not found." } });
  if (rule.status !== BranchShareRuleStatus.DRAFT) return res.status(409).json({ error: { code: "BRANCH_SHARE_RULE_NOT_DRAFT", message: "Only draft share rules can be previewed." } });
  const partners = await prisma.branchPartnerAgreement.findMany({
    where: {
      branchId: rule.branchId, status: BranchPartnerAgreementStatus.ACTIVE,
      partner: { is: { active: true, role: UserRole.BRANCH_PARTNER } },
      startDate: { lte: rule.effectiveFrom },
      OR: [{ endDate: null }, { endDate: { gt: rule.effectiveFrom } }]
    },
    select: { userId: true, participationWeightBps: true, partner: { select: { name: true, email: true } } },
    orderBy: { userId: "asc" }
  });
  if (!partners.length) return res.status(409).json({ error: { code: "BRANCH_PARTNERS_REQUIRED", message: "At least one active partner agreement is required before a share preview can be generated." } });
  let eligibleBase = new Prisma.Decimal(body.baseAmount);
  const deductions = [
    [rule.excludeTaxes, body.taxAmount],
    [rule.excludeDiscounts, body.discountAmount],
    [rule.excludeRefunds, body.refundAmount],
    [rule.excludePassThroughExpenses, body.passThroughExpenseAmount],
    [rule.excludeMaterialLabourCosts, body.materialLabourCostAmount],
    [rule.excludeFinanceCharges, body.financeChargeAmount],
    [rule.excludeReferralRewards, body.referralRewardAmount]
  ] as const;
  for (const [exclude, amount] of deductions) if (exclude) eligibleBase = eligibleBase.minus(amount);
  if (eligibleBase.isNegative()) return res.status(400).json({ error: { code: "NEGATIVE_ELIGIBLE_BASE", message: "Configured exclusions exceed the sample base amount." } });
  let totalShare = eligibleBase.mul(rule.rateBasisPoints).div(10000);
  if (rule.floorAmount && totalShare.lessThan(rule.floorAmount)) totalShare = rule.floorAmount;
  if (rule.capAmount && totalShare.greaterThan(rule.capAmount)) totalShare = rule.capAmount;
  totalShare = new Prisma.Decimal(totalShare.toFixed(rule.roundingScale));
  const totalWeight = partners.reduce((sum, partner) => sum + partner.participationWeightBps, 0);
  const allocationValid = rule.allocationMethod === BranchPartnerAllocationMethod.EQUAL_SPLIT || totalWeight === 10000;
  const allocations: Array<{ userId: string; name: string; weightBasisPoints: number; amount: string }> = [];
  if (allocationValid) {
    let allocated = new Prisma.Decimal(0);
    partners.forEach((partner, index) => {
      const equalWeightBase = Math.floor(10000 / partners.length);
      const equalWeightRemainder = 10000 % partners.length;
      const weight = rule.allocationMethod === BranchPartnerAllocationMethod.EQUAL_SPLIT
        ? equalWeightBase + (index < equalWeightRemainder ? 1 : 0)
        : partner.participationWeightBps;
      const amount = index === partners.length - 1
        ? totalShare.minus(allocated)
        : new Prisma.Decimal(totalShare.mul(weight).div(10000).toFixed(rule.roundingScale));
      allocated = allocated.plus(amount);
      allocations.push({ userId: partner.userId, name: partner.partner.name, weightBasisPoints: weight, amount: amount.toFixed(rule.roundingScale) });
    });
  }
  const snapshot = {
    baseAmount: body.baseAmount, deductions: {
      taxes: rule.excludeTaxes ? body.taxAmount : 0,
      discounts: rule.excludeDiscounts ? body.discountAmount : 0,
      refunds: rule.excludeRefunds ? body.refundAmount : 0,
      passThroughExpenses: rule.excludePassThroughExpenses ? body.passThroughExpenseAmount : 0,
      materialLabourCosts: rule.excludeMaterialLabourCosts ? body.materialLabourCostAmount : 0,
      financeCharges: rule.excludeFinanceCharges ? body.financeChargeAmount : 0,
      referralRewards: rule.excludeReferralRewards ? body.referralRewardAmount : 0
    },
    calculationBase: rule.calculationBase, rateBasisPoints: rule.rateBasisPoints,
    eligibleBase: eligibleBase.toFixed(rule.roundingScale), totalShare: totalShare.toFixed(rule.roundingScale),
    allocationMethod: rule.allocationMethod, totalPartnerWeightBasisPoints: totalWeight, allocationValid,
    eligibleMilestones: rule.eligibleMilestones,
    partners: partners.map(partner => ({ userId: partner.userId, weightBasisPoints: partner.participationWeightBps })),
    allocations, roundingScale: rule.roundingScale, capAmount: rule.capAmount?.toString() ?? null, floorAmount: rule.floorAmount?.toString() ?? null
  };
  const saved = await prisma.$transaction(async tx => {
    const updated = await tx.branchShareRule.update({ where: { id }, data: { previewedAt: new Date(), previewSnapshot: snapshot as Prisma.InputJsonValue } });
    await audit(tx, req.user!.id, "BRANCH_SHARE_RULE_PREVIEWED", "BranchShareRule", id, { branchId: rule.branchId, version: rule.version, calculationBase: rule.calculationBase, totalShare: totalShare.toFixed(rule.roundingScale), allocationValid });
    return updated;
  });
  return res.json({ rule: saved, preview: snapshot, message: allocationValid ? "Worked sample preview saved. Review the inputs before independent approval." : "Preview saved, but fixed partner weights must total 10,000 basis points before approval." });
}));

app.post("/api/branch-share-rules/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const rule = await prisma.branchShareRule.findUnique({ where: { id } });
  if (!rule) return res.status(404).json({ error: { code: "BRANCH_SHARE_RULE_NOT_FOUND", message: "Branch share rule was not found." } });
  if (rule.status !== BranchShareRuleStatus.DRAFT) return res.status(409).json({ error: { code: "BRANCH_SHARE_RULE_ALREADY_REVIEWED", message: "Only draft share rules can be approved." } });
  if (!isMakerCheckerValid(rule.createdById, req.user!.id)) return res.status(403).json({ error: { code: "MAKER_CHECKER_VIOLATION", message: "The share rule creator cannot approve their own rule." } });
  try {
    const updated = await prisma.$transaction(async tx => {
      const current = await tx.branchShareRule.findUnique({ where: { id } });
      if (!current || current.status !== BranchShareRuleStatus.DRAFT) throw Object.assign(new Error("Only draft share rules can be approved."), { status: 409, code: "BRANCH_SHARE_RULE_ALREADY_REVIEWED" });
      const branchRecord = await tx.branch.findFirst({ where: { id: current.branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] }, select: { id: true } });
      if (!branchRecord) throw Object.assign(new Error("The branch is no longer active."), { status: 409, code: "BRANCH_NOT_ACTIVE" });
      if (!current.previewedAt || !current.previewSnapshot) throw Object.assign(new Error("A worked calculation preview is required before approval."), { status: 409, code: "BRANCH_SHARE_RULE_PREVIEW_REQUIRED" });
      const previewSnapshot = current.previewSnapshot as unknown as { allocationValid?: boolean; partners?: Array<{ userId: string; weightBasisPoints: number }> };
      const activePartners = await tx.branchPartnerAgreement.findMany({
        where: {
          branchId: current.branchId, status: BranchPartnerAgreementStatus.ACTIVE,
          partner: { is: { active: true, role: UserRole.BRANCH_PARTNER } },
          startDate: { lte: current.effectiveFrom },
          OR: [{ endDate: null }, { endDate: { gt: current.effectiveFrom } }]
        },
        select: { userId: true, participationWeightBps: true },
        orderBy: { userId: "asc" }
      });
      const currentPartnerFingerprint = activePartners.map(partner => ({ userId: partner.userId, weightBasisPoints: partner.participationWeightBps }));
      if (JSON.stringify(currentPartnerFingerprint) !== JSON.stringify(previewSnapshot.partners ?? [])) throw Object.assign(new Error("Partner agreements changed after preview. Generate a fresh calculation preview."), { status: 409, code: "BRANCH_SHARE_RULE_PREVIEW_STALE" });
      if (!previewSnapshot.allocationValid) throw Object.assign(new Error("Partner allocation is invalid. Correct the partner weights and generate a new preview."), { status: 409, code: "BRANCH_PARTNER_WEIGHTS_INVALID" });
      const totalWeight = activePartners.reduce((sum, partner) => sum + partner.participationWeightBps, 0);
      if (current.allocationMethod === BranchPartnerAllocationMethod.FIXED_WEIGHTS && (!activePartners.length || totalWeight !== 10000)) throw Object.assign(new Error("Fixed partner weights must total exactly 10,000 basis points for the rule effective date."), { status: 409, code: "BRANCH_PARTNER_WEIGHTS_INVALID" });
      const overlapping = await tx.branchShareRule.findFirst({
        where: {
          id: { not: id }, branchId: current.branchId, businessType: current.businessType, status: BranchShareRuleStatus.APPROVED,
          effectiveFrom: { lte: current.effectiveTo ?? new Date("9999-12-31T00:00:00.000Z") },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: current.effectiveFrom } }]
        }
      });
      if (overlapping) throw Object.assign(new Error("An approved share rule already overlaps this business type and effective period."), { status: 409, code: "BRANCH_SHARE_RULE_OVERLAP" });
      const saved = await tx.branchShareRule.update({ where: { id }, data: { status: BranchShareRuleStatus.APPROVED, approvedById: req.user!.id, approvedAt: new Date() } });
      await audit(tx, req.user!.id, "BRANCH_SHARE_RULE_APPROVED", "BranchShareRule", id, { branchId: current.branchId, businessType: current.businessType, rateBasisPoints: current.rateBasisPoints });
      return saved;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return res.json({ rule: updated, message: "Branch share rule approved." });
  } catch (error) {
    if ((error as { code?: string }).code === "P2034") return res.status(409).json({ error: { code: "BRANCH_SHARE_RULE_CONCURRENT_CHANGE", message: "The share rule changed during approval. Refresh and retry." } });
    throw error;
  }
}));

app.post("/api/branch-share-rules/:id/retire", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ reason: z.string().trim().min(10).max(1000) }).parse(req.body);
  const rule = await prisma.branchShareRule.findUnique({ where: { id } });
  if (!rule) return res.status(404).json({ error: { code: "BRANCH_SHARE_RULE_NOT_FOUND", message: "Branch share rule was not found." } });
  if (rule.status !== BranchShareRuleStatus.APPROVED) return res.status(409).json({ error: { code: "BRANCH_SHARE_RULE_NOT_ACTIVE", message: "Only approved share rules can be retired." } });
  if (!isMakerCheckerValid(rule.createdById, req.user!.id)) return res.status(403).json({ error: { code: "MAKER_CHECKER_VIOLATION", message: "The share rule creator cannot retire their own rule." } });
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.branchShareRule.update({ where: { id }, data: { status: BranchShareRuleStatus.RETIRED, retiredById: req.user!.id, retiredAt: new Date(), retirementReason: body.reason } });
    await audit(tx, req.user!.id, "BRANCH_SHARE_RULE_RETIRED", "BranchShareRule", id, { branchId: rule.branchId, businessType: rule.businessType, reason: body.reason });
    return saved;
  });
  return res.json({ rule: updated, message: "Branch share rule retired." });
}));

app.post("/api/projects/:id/branch-attribution", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  const body = z.object({ branchId: z.string().uuid(), notes: z.string().trim().max(1000).optional() }).parse(req.body);
  const [project, branchRecord] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId } }),
    prisma.branch.findFirst({ where: { id: body.branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } })
  ]);
  if (!project) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Active branch was not found." } });
  if (project.branchId) return res.status(409).json({ error: { code: "PROJECT_BRANCH_ALREADY_ASSIGNED", message: "Project already belongs to a branch. Use a controlled reassignment workflow." } });
  const attribution = await prisma.$transaction(async tx => {
    const updated = await tx.project.update({ where: { id: projectId }, data: { branchId: body.branchId } });
    const record = await tx.branchAttribution.create({ data: { branchId: body.branchId, sourceType: BranchAttributionSource.PROJECT, sourceId: projectId, assignedById: req.user!.id, notes: body.notes } });
    await audit(tx, req.user!.id, "PROJECT_BRANCH_ATTRIBUTED", "Project", projectId, { branchId: body.branchId, attributionId: record.id });
    return { project: updated, attribution: record };
  });
  return res.status(201).json({ ...attribution, message: "Project attributed to branch." });
}));

app.post("/api/leads/:id/branch-attribution", authenticate, allow(...branchAdminRoles), asyncRoute(async (req, res) => {
  const leadId = routeParam(req, "id");
  const body = z.object({ branchId: z.string().uuid(), notes: z.string().trim().max(1000).optional() }).parse(req.body);
  const [lead, branchRecord] = await Promise.all([
    prisma.lead.findUnique({ where: { id: leadId } }),
    prisma.branch.findFirst({ where: { id: body.branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] } })
  ]);
  if (!lead) return res.status(404).json({ error: { code: "LEAD_NOT_FOUND", message: "Enquiry was not found." } });
  if (!branchRecord) return res.status(404).json({ error: { code: "BRANCH_NOT_FOUND", message: "Active branch was not found." } });
  if (lead.branchId) return res.status(409).json({ error: { code: "LEAD_BRANCH_ALREADY_ASSIGNED", message: "Lead already belongs to a branch. Use a controlled reassignment workflow." } });
  const attribution = await prisma.$transaction(async tx => {
    const updated = await tx.lead.update({ where: { id: leadId }, data: { branchId: body.branchId } });
    const record = await tx.branchAttribution.create({ data: { branchId: body.branchId, sourceType: BranchAttributionSource.LEAD, sourceId: leadId, assignedById: req.user!.id, notes: body.notes } });
    await audit(tx, req.user!.id, "LEAD_BRANCH_ATTRIBUTED", "Lead", leadId, { branchId: body.branchId, attributionId: record.id });
    return { lead: updated, attribution: record };
  });
  return res.status(201).json({ ...attribution, message: "Lead attributed to branch." });
}));

const documentMaxBytes = 15 * 1024 * 1024;
const allowedDocumentTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
let privateObjectStore: S3Client | null = null;
function getPrivateObjectStore() {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) throw Object.assign(new Error("Private document storage is not configured. Please contact the administrator."), { status: 503, code: "DOCUMENT_STORAGE_NOT_CONFIGURED" });
  if (!privateObjectStore) {
    privateObjectStore = new S3Client({
      region: process.env.S3_REGION || "ap-south-1",
      ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT } : {}),
      ...(process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY ? {
        credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
      } : {}),
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true"
    });
  }
  return { client: privateObjectStore, bucket };
}
const documentUploadSchema = z.object({
  fileName: z.string().min(1).max(180),
  contentType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive().max(documentMaxBytes),
  category: z.nativeEnum(ProjectDocumentCategory).default(ProjectDocumentCategory.OTHER),
  description: z.string().max(500).optional(),
  projectUpdateId: z.string().uuid().optional(),
  customerVisible: z.boolean().default(false)
});
const safeFileName = (name: string) => name.replace(/[\/\\\u0000-\u001f\u007f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 180) || "document";

const money = (v: Prisma.Decimal | number | string) => new Prisma.Decimal(v);
const audit = (tx: Prisma.TransactionClient, actorId: string, action: string, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) =>
  tx.auditLog.create({ data: { actorId, action, entityType, entityId, metadata } });

const notify = (tx: Prisma.TransactionClient, data: {
  recipientId: string; actorId?: string; projectId?: string; type: NotificationType;
  title: string; message: string; entityType?: string; entityId?: string;
}) => tx.notification.create({ data });


app.get("/health", (_req, res) => res.json({ status: "ok", service: "sanora-api", timestamp: new Date().toISOString() }));


const enquiryLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many enquiries. Please try again later." } })
});
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, skipSuccessfulRequests: true, standardHeaders: "draft-8", legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: { code: "LOGIN_RATE_LIMITED", message: "Too many sign-in attempts. Please wait before trying again." } })
});
app.post("/api/public/enquiries", enquiryLimiter, asyncRoute(async (req, res) => {
  const body = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254).optional().or(z.literal("")),
    phone: z.string().trim().regex(/^[+0-9()\-\s]{7,24}$/),
    interest: z.string().trim().min(2).max(120),
    message: z.string().trim().max(2000).optional(),
    companyWebsite: z.string().max(300).optional()
  }).parse(req.body);
  if (body.companyWebsite) return res.status(201).json({ message: "Thank you. Your enquiry has been received." });
  const lead = await prisma.$transaction(async tx => {
    const created = await tx.lead.create({ data: {
      name: body.name, email: body.email ? body.email.toLowerCase() : null,
      phone: body.phone, interest: body.interest, message: body.message, source: "WEBSITE"
    } });
    const recipients = await tx.user.findMany({
      where: { active: true, role: { in: [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.SALES] } },
      select: { id: true }
    });
    if (recipients.length) await tx.notification.createMany({ data: recipients.map(user => ({
      recipientId: user.id, type: NotificationType.GENERAL, title: "New website enquiry",
      message: created.name + " is interested in " + created.interest + ".",
      entityType: "Lead", entityId: created.id
    })) });
    return created;
  });
  return res.status(201).json({ leadId: lead.id, message: "Thank you. Your enquiry has been received. The Sanora team will contact you shortly." });
}));

app.post("/api/auth/login", loginLimiter, asyncRoute(async (req, res) => {
  const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
  if (!user || !user.active || !(await bcrypt.compare(body.password, user.passwordHash))) {
    return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Email or password is incorrect." }, correlationId: res.locals.correlationId });
  }
  const sessionId = randomUUID();
  const token = jwt.sign({ email: user.email, role: user.role }, jwtSecret!, {
    subject: user.id, jwtid: sessionId, issuer: jwtIssuer, audience: jwtAudience, algorithm: "HS256",
    expiresIn: (process.env.JWT_EXPIRES_IN || "8h") as jwt.SignOptions["expiresIn"]
  });
  const claims = jwt.decode(token) as jwt.JwtPayload;
  if (typeof claims.exp !== "number") throw new Error("Configured JWT expiry did not produce an expiration.");
  await prisma.authSession.create({ data: { id: sessionId, userId: user.id, expiresAt: new Date(claims.exp * 1000) } });
  return res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
}));
app.post("/api/auth/logout", authenticate, asyncRoute(async (req, res) => {
  await prisma.authSession.updateMany({
    where: { id: req.user!.sessionId, userId: req.user!.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  return res.status(204).end();
}));
app.post("/api/auth/logout-all", authenticate, asyncRoute(async (req, res) => {
  await prisma.authSession.updateMany({
    where: { userId: req.user!.id, revokedAt: null },
    data: { revokedAt: new Date() }
  });
  return res.status(204).end();
}));
app.get("/api/auth/me", authenticate, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { id: true, name: true, email: true, role: true, active: true } });
  if (!user?.active) return res.status(401).json({ error: { code: "ACCOUNT_DISABLED", message: "This account is not active." } });
  return res.json({ user });
}));

const propertyAdminRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS];
const propertyReviewerRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR];
const propertyReadRoles: UserRole[] = [...propertyAdminRoles, UserRole.SALES, UserRole.FRONT_DESK, UserRole.SITE_ENGINEER, UserRole.PROCUREMENT, UserRole.FINANCE, UserRole.AUDITOR, UserRole.CUSTOMER];

const propertyOfferingCreateSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/),
  name: z.string().trim().min(3).max(160),
  category: z.nativeEnum(PropertyCategory),
  description: z.string().trim().max(2000).optional(),
  address: z.string().trim().max(300).optional(),
  locality: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(120),
  country: z.string().trim().min(2).max(120).default("India"),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional()
}).superRefine((value, ctx) => {
  if ((value.latitude === undefined) !== (value.longitude === undefined)) ctx.addIssue({ code: "custom", message: "Latitude and longitude must be supplied together.", path: ["latitude"] });
});
const propertyOfferingUpdateSchema = z.object({
  name: z.string().trim().min(3).max(160).optional(),
  category: z.nativeEnum(PropertyCategory).optional(),
  description: z.string().trim().max(2000).optional(),
  address: z.string().trim().max(300).optional(),
  locality: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2).max(120).optional(),
  state: z.string().trim().min(2).max(120).optional(),
  country: z.string().trim().min(2).max(120).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional()
}).superRefine((value, ctx) => {
  if ((value.latitude === undefined) !== (value.longitude === undefined)) ctx.addIssue({ code: "custom", message: "Latitude and longitude must be supplied together.", path: ["latitude"] });
});
const propertyUnitCreateSchema = z.object({
  unitNumber: z.string().trim().min(1).max(40),
  length: z.number().positive().max(100000).optional(),
  width: z.number().positive().max(100000).optional(),
  area: z.number().positive().max(100000000).optional(),
  areaUnit: z.nativeEnum(PropertyAreaUnit).default(PropertyAreaUnit.SQ_FT),
  facing: z.string().trim().max(40).optional(),
  roadWidth: z.number().positive().max(10000).optional(),
  floorLabel: z.string().trim().max(60).optional(),
  builtUpArea: z.number().positive().max(100000000).optional(),
  askingPrice: z.number().nonnegative().max(100000000000).optional(),
  pricePerUnit: z.number().nonnegative().max(100000000).optional(),
  taxes: z.number().nonnegative().max(1000000000).default(0),
  additionalCharges: z.number().nonnegative().max(1000000000).default(0)
});
const propertyUnitUpdateSchema = propertyUnitCreateSchema.partial().omit({ unitNumber: true });

app.get("/api/properties", authenticate, asyncRoute(async (req, res) => {
  if (!propertyReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "PROPERTY_ACCESS_DENIED", message: "You do not have permission to view property inventory." } });
  const customerView = req.user!.role === UserRole.CUSTOMER;
  const properties = await prisma.propertyOffering.findMany({
    where: customerView ? { status: PropertyOfferingStatus.PUBLISHED } : undefined,
    orderBy: { updatedAt: "desc" },
    include: { units: { where: customerView ? { status: PropertyUnitStatus.AVAILABLE } : undefined, orderBy: { unitNumber: "asc" } } }
  });
  return res.json({ properties });
}));
app.get("/api/properties/:id", authenticate, asyncRoute(async (req, res) => {
  if (!propertyReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "PROPERTY_ACCESS_DENIED", message: "You do not have permission to view property inventory." } });
  const customerView = req.user!.role === UserRole.CUSTOMER;
  const property = await prisma.propertyOffering.findFirst({
    where: { id: routeParam(req, "id"), ...(customerView ? { status: PropertyOfferingStatus.PUBLISHED } : {}) },
    include: { units: { where: customerView ? { status: PropertyUnitStatus.AVAILABLE } : undefined, orderBy: { unitNumber: "asc" } } }
  });
  if (!property) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
  return res.json({ property });
}));
app.post("/api/properties", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const body = propertyOfferingCreateSchema.parse(req.body);
  const property = await prisma.$transaction(async tx => {
    const created = await tx.propertyOffering.create({ data: { ...body, createdById: req.user!.id } });
    await audit(tx, req.user!.id, "PROPERTY_OFFERING_CREATED", "PropertyOffering", created.id, { code: created.code, category: created.category });
    return created;
  });
  return res.status(201).json({ property, message: "Property offering created as draft." });
}));
app.patch("/api/properties/:id", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = propertyOfferingUpdateSchema.parse(req.body);
  if (Object.keys(body).length === 0) return res.status(400).json({ error: { code: "EMPTY_PROPERTY_UPDATE", message: "Provide at least one property field to update." } });
  const current = await prisma.propertyOffering.findUnique({ where: { id } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
  if (current.status !== PropertyOfferingStatus.DRAFT && current.status !== PropertyOfferingStatus.REJECTED) return res.status(409).json({ error: { code: "PROPERTY_OFFERING_LOCKED", message: "Only draft or rejected property offerings can be edited." } });
  const property = await prisma.$transaction(async tx => {
    const updated = await tx.propertyOffering.update({ where: { id }, data: body });
    await audit(tx, req.user!.id, "PROPERTY_OFFERING_UPDATED", "PropertyOffering", id, { fields: Object.keys(body) });
    return updated;
  });
  return res.json({ property, message: "Property offering updated." });
}));
app.post("/api/properties/:id/submit", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyOffering.updateMany({
      where: { id, status: { in: [PropertyOfferingStatus.DRAFT, PropertyOfferingStatus.REJECTED] } },
      data: { status: PropertyOfferingStatus.IN_REVIEW, reviewNotes: null, reviewedById: null, reviewedAt: null }
    });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_OFFERING_SUBMITTED", "PropertyOffering", id, { status: PropertyOfferingStatus.IN_REVIEW });
    return updated;
  });
  if (!result.count) {
    const exists = await prisma.propertyOffering.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
    return res.status(409).json({ error: { code: "INVALID_PROPERTY_TRANSITION", message: "Only draft or rejected property offerings can be submitted for review." } });
  }
  const property = await prisma.propertyOffering.findUniqueOrThrow({ where: { id } });
  return res.json({ property, message: "Property offering submitted for review." });
}));
app.post("/api/properties/:id/review", authenticate, allow(...propertyReviewerRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ decision: z.enum(["APPROVE", "REJECT"]), notes: z.string().trim().min(3).max(1000).optional() }).superRefine((value, ctx) => {
    if (value.decision === "REJECT" && !value.notes) ctx.addIssue({ code: "custom", message: "A reason is required when rejecting a property offering.", path: ["notes"] });
  }).parse(req.body);
  const current = await prisma.propertyOffering.findUnique({ where: { id }, select: { id: true, createdById: true, status: true } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
  if (current.createdById === req.user!.id) return res.status(403).json({ error: { code: "PROPERTY_MAKER_CANNOT_REVIEW", message: "The person who created this property offering cannot review it." } });
  const status = body.decision === "APPROVE" ? PropertyOfferingStatus.APPROVED : PropertyOfferingStatus.REJECTED;
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyOffering.updateMany({
      where: { id, status: PropertyOfferingStatus.IN_REVIEW },
      data: { status, reviewNotes: body.notes, reviewedById: req.user!.id, reviewedAt: new Date() }
    });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_OFFERING_REVIEWED", "PropertyOffering", id, { decision: body.decision, notes: body.notes });
    return updated;
  });
  if (!result.count) {
    const exists = await prisma.propertyOffering.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
    return res.status(409).json({ error: { code: "PROPERTY_NOT_AWAITING_REVIEW", message: "Only property offerings awaiting review can be reviewed." } });
  }
  const property = await prisma.propertyOffering.findUniqueOrThrow({ where: { id } });
  return res.json({ property, message: body.decision === "APPROVE" ? "Property offering approved." : "Property offering returned with a reason." });
}));
app.post("/api/properties/:id/publish", authenticate, allow(...propertyReviewerRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyOffering.updateMany({
      where: { id, status: PropertyOfferingStatus.APPROVED },
      data: { status: PropertyOfferingStatus.PUBLISHED, publishedAt: new Date() }
    });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_OFFERING_PUBLISHED", "PropertyOffering", id, {});
    return updated;
  });
  if (!result.count) {
    const exists = await prisma.propertyOffering.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
    return res.status(409).json({ error: { code: "PROPERTY_NOT_APPROVED", message: "Only approved property offerings can be published." } });
  }
  const property = await prisma.propertyOffering.findUniqueOrThrow({ where: { id } });
  return res.json({ property, message: "Property offering published to the customer portal." });
}));
app.post("/api/properties/:id/units", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const offeringId = routeParam(req, "id");
  const body = propertyUnitCreateSchema.parse(req.body);
  const offering = await prisma.propertyOffering.findUnique({ where: { id: offeringId }, select: { id: true, status: true } });
  if (!offering) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
  if (offering.status !== PropertyOfferingStatus.DRAFT && offering.status !== PropertyOfferingStatus.REJECTED) return res.status(409).json({ error: { code: "PROPERTY_UNITS_LOCKED", message: "Add or change inventory before submitting the offering for review." } });
  const unit = await prisma.$transaction(async tx => {
    const created = await tx.propertyUnit.create({ data: { ...body, offeringId } });
    await audit(tx, req.user!.id, "PROPERTY_UNIT_CREATED", "PropertyUnit", created.id, { offeringId, unitNumber: created.unitNumber });
    return created;
  });
  return res.status(201).json({ unit, message: "Property unit added to the draft offering." });
}));
app.patch("/api/property-units/:id", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = propertyUnitUpdateSchema.parse(req.body);
  if (Object.keys(body).length === 0) return res.status(400).json({ error: { code: "EMPTY_PROPERTY_UNIT_UPDATE", message: "Provide at least one unit field to update." } });
  const current = await prisma.propertyUnit.findUnique({ where: { id }, include: { offering: { select: { status: true } } } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_UNIT_NOT_FOUND", message: "Property unit was not found." } });
  if (current.offering.status !== PropertyOfferingStatus.DRAFT && current.offering.status !== PropertyOfferingStatus.REJECTED) return res.status(409).json({ error: { code: "PROPERTY_UNITS_LOCKED", message: "Property units are locked after the offering is submitted for review." } });
  const unit = await prisma.$transaction(async tx => {
    const updated = await tx.propertyUnit.update({ where: { id }, data: body });
    await audit(tx, req.user!.id, "PROPERTY_UNIT_UPDATED", "PropertyUnit", id, { fields: Object.keys(body) });
    return updated;
  });
  return res.json({ unit, message: "Property unit updated." });
}));
app.post("/api/property-units/:id/status", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ status: z.nativeEnum(PropertyUnitStatus), reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const current = await prisma.propertyUnit.findUnique({ where: { id }, include: { offering: { select: { status: true } } } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_UNIT_NOT_FOUND", message: "Property unit was not found." } });
  if (current.offering.status !== PropertyOfferingStatus.PUBLISHED) return res.status(409).json({ error: { code: "PROPERTY_NOT_PUBLISHED", message: "Unit availability can change only after the offering is published." } });
  const transitions: Record<PropertyUnitStatus, PropertyUnitStatus[]> = {
    AVAILABLE: [PropertyUnitStatus.RESERVED, PropertyUnitStatus.BLOCKED, PropertyUnitStatus.WITHDRAWN],
    RESERVED: [PropertyUnitStatus.AVAILABLE, PropertyUnitStatus.BOOKED, PropertyUnitStatus.BLOCKED],
    BOOKED: [PropertyUnitStatus.AVAILABLE, PropertyUnitStatus.SOLD],
    SOLD: [], BLOCKED: [PropertyUnitStatus.AVAILABLE, PropertyUnitStatus.WITHDRAWN], WITHDRAWN: []
  };
  if (!transitions[current.status].includes(body.status)) return res.status(409).json({ error: { code: "INVALID_PROPERTY_UNIT_TRANSITION", message: "This unit cannot move from " + current.status + " to " + body.status + "." } });
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyUnit.updateMany({ where: { id, status: current.status }, data: { status: body.status } });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_UNIT_STATUS_CHANGED", "PropertyUnit", id, { from: current.status, to: body.status, reason: body.reason });
    return updated;
  });
  if (!result.count) return res.status(409).json({ error: { code: "PROPERTY_UNIT_CHANGED", message: "This unit was updated by another user. Refresh before trying again." } });
  const unit = await prisma.propertyUnit.findUniqueOrThrow({ where: { id } });
  return res.json({ unit, message: "Property unit status updated." });
}));

const propertySchemeLineSchema = z.object({
  sequence: z.number().int().min(1).max(100),
  label: z.string().trim().min(2).max(120),
  lineType: z.nativeEnum(PropertySchemeLineType),
  frequency: z.nativeEnum(PropertySchemeFrequency),
  installmentCount: z.number().int().min(1).max(120),
  dueOffsetDays: z.number().int().min(0).max(3650).default(0),
  fixedAmount: z.number().positive().max(100000000000).optional(),
  minimumAmount: z.number().positive().max(100000000000).optional(),
  suggestedAmount: z.number().positive().max(100000000000).optional(),
  maximumAmount: z.number().positive().max(100000000000).optional(),
  notes: z.string().trim().max(500).optional()
});
const propertySchemeFieldsSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/),
  name: z.string().trim().min(3).max(160),
  description: z.string().trim().max(2000).optional(),
  planType: z.nativeEnum(PropertySchemePlanType),
  totalPrice: z.number().positive().max(100000000000),
  lines: z.array(propertySchemeLineSchema).min(1).max(50)
});
const validatePropertyScheme = (value: z.infer<typeof propertySchemeFieldsSchema>, ctx: z.RefinementCtx) => {
  const sequences = value.lines.map(line => line.sequence);
  if (new Set(sequences).size !== sequences.length) ctx.addIssue({ code: "custom", message: "Schedule line sequence numbers must be unique.", path: ["lines"] });
  let fixedTotal = new Prisma.Decimal(0);
  value.lines.forEach((line, index) => {
    if (line.lineType === PropertySchemeLineType.LUMP_SUM && (line.frequency !== PropertySchemeFrequency.ONCE || line.installmentCount !== 1)) {
      ctx.addIssue({ code: "custom", message: "A lump-sum line must be a single ONCE payment.", path: ["lines", index, "frequency"] });
    }
    if (line.lineType === PropertySchemeLineType.RECURRING && line.frequency === PropertySchemeFrequency.ONCE) {
      ctx.addIssue({ code: "custom", message: "A recurring line must use a recurring frequency.", path: ["lines", index, "frequency"] });
    }
    if (value.planType === PropertySchemePlanType.FIXED) {
      if (line.fixedAmount === undefined || line.minimumAmount !== undefined || line.suggestedAmount !== undefined || line.maximumAmount !== undefined) {
        ctx.addIssue({ code: "custom", message: "Fixed plans require a fixed amount and cannot use flexible amount bounds.", path: ["lines", index, "fixedAmount"] });
      } else {
        fixedTotal = fixedTotal.add(new Prisma.Decimal(line.fixedAmount).mul(line.installmentCount));
      }
    } else {
      if (line.fixedAmount !== undefined || line.minimumAmount === undefined) ctx.addIssue({ code: "custom", message: "Flexible plans require a minimum amount and cannot set a fixed amount.", path: ["lines", index, "minimumAmount"] });
      if (line.suggestedAmount !== undefined && line.minimumAmount !== undefined && line.suggestedAmount < line.minimumAmount) ctx.addIssue({ code: "custom", message: "Suggested amount cannot be below the minimum amount.", path: ["lines", index, "suggestedAmount"] });
      if (line.maximumAmount !== undefined && line.minimumAmount !== undefined && line.maximumAmount < line.minimumAmount) ctx.addIssue({ code: "custom", message: "Maximum amount cannot be below the minimum amount.", path: ["lines", index, "maximumAmount"] });
      if (line.maximumAmount !== undefined && line.suggestedAmount !== undefined && line.maximumAmount < line.suggestedAmount) ctx.addIssue({ code: "custom", message: "Maximum amount cannot be below the suggested amount.", path: ["lines", index, "maximumAmount"] });
    }
  });
  if (value.planType === PropertySchemePlanType.FIXED && !fixedTotal.equals(new Prisma.Decimal(value.totalPrice))) {
    ctx.addIssue({ code: "custom", message: "Fixed schedule amounts multiplied by their installment counts must equal the total property price.", path: ["totalPrice"] });
  }
};
const propertySchemeCreateSchema = propertySchemeFieldsSchema.superRefine(validatePropertyScheme);
const propertySchemeUpdateSchema = propertySchemeFieldsSchema.omit({ code: true }).superRefine((value, ctx) => validatePropertyScheme({ ...value, code: "UPDATE" }, ctx));

app.get("/api/property-schemes", authenticate, asyncRoute(async (req, res) => {
  if (!propertyReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "PROPERTY_ACCESS_DENIED", message: "You do not have permission to view property schemes." } });
  const customerView = req.user!.role === UserRole.CUSTOMER;
  const schemes = await prisma.propertyScheme.findMany({
    where: customerView ? { status: PropertySchemeStatus.PUBLISHED, offering: { is: { status: PropertyOfferingStatus.PUBLISHED } } } : undefined,
    orderBy: { updatedAt: "desc" },
    include: { lines: { orderBy: { sequence: "asc" } }, offering: { select: { id: true, code: true, name: true, category: true, city: true, state: true, status: true } } }
  });
  return res.json({ schemes });
}));

app.get("/api/property-schemes/:id", authenticate, asyncRoute(async (req, res) => {
  if (!propertyReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "PROPERTY_ACCESS_DENIED", message: "You do not have permission to view property schemes." } });
  const customerView = req.user!.role === UserRole.CUSTOMER;
  const scheme = await prisma.propertyScheme.findFirst({
    where: { id: routeParam(req, "id"), ...(customerView ? { status: PropertySchemeStatus.PUBLISHED, offering: { status: PropertyOfferingStatus.PUBLISHED } } : {}) },
    include: { lines: { orderBy: { sequence: "asc" } }, offering: { select: { id: true, code: true, name: true, category: true, city: true, state: true, status: true } } }
  });
  if (!scheme) return res.status(404).json({ error: { code: "PROPERTY_SCHEME_NOT_FOUND", message: "Property scheme was not found." } });
  return res.json({ scheme });
}));

app.post("/api/properties/:id/schemes", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const offeringId = routeParam(req, "id");
  const body = propertySchemeCreateSchema.parse(req.body);
  const offering = await prisma.propertyOffering.findUnique({ where: { id: offeringId }, select: { id: true, status: true } });
  if (!offering) return res.status(404).json({ error: { code: "PROPERTY_NOT_FOUND", message: "Property offering was not found." } });
  if (offering.status !== PropertyOfferingStatus.APPROVED && offering.status !== PropertyOfferingStatus.PUBLISHED) return res.status(409).json({ error: { code: "PROPERTY_NOT_APPROVED", message: "A scheme can be configured only for an approved property offering." } });
  const scheme = await prisma.$transaction(async tx => {
    const created = await tx.propertyScheme.create({
      data: {
        offeringId, code: body.code, name: body.name, description: body.description,
        planType: body.planType, totalPrice: new Prisma.Decimal(body.totalPrice), createdById: req.user!.id,
        lines: { create: body.lines.map(line => ({ ...line, fixedAmount: line.fixedAmount === undefined ? undefined : new Prisma.Decimal(line.fixedAmount), minimumAmount: line.minimumAmount === undefined ? undefined : new Prisma.Decimal(line.minimumAmount), suggestedAmount: line.suggestedAmount === undefined ? undefined : new Prisma.Decimal(line.suggestedAmount), maximumAmount: line.maximumAmount === undefined ? undefined : new Prisma.Decimal(line.maximumAmount) })) }
      },
      include: { lines: { orderBy: { sequence: "asc" } } }
    });
    await audit(tx, req.user!.id, "PROPERTY_SCHEME_CREATED", "PropertyScheme", created.id, { offeringId, code: created.code, planType: created.planType });
    return created;
  });
  return res.status(201).json({ scheme, message: "Property payment-plan template created as a draft. No payment has been collected." });
}));

app.patch("/api/property-schemes/:id", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = propertySchemeUpdateSchema.parse(req.body);
  const current = await prisma.propertyScheme.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_SCHEME_NOT_FOUND", message: "Property scheme was not found." } });
  if (current.status !== PropertySchemeStatus.DRAFT && current.status !== PropertySchemeStatus.REJECTED) return res.status(409).json({ error: { code: "PROPERTY_SCHEME_LOCKED", message: "Only draft or rejected schemes can be edited." } });
  const scheme = await prisma.$transaction(async tx => {
    const updated = await tx.propertyScheme.updateMany({
      where: { id, status: { in: [PropertySchemeStatus.DRAFT, PropertySchemeStatus.REJECTED] } },
      data: { name: body.name, description: body.description, planType: body.planType, totalPrice: new Prisma.Decimal(body.totalPrice) }
    });
    if (!updated.count) throw Object.assign(new Error("This scheme was updated by another user. Refresh before editing."), { status: 409, code: "PROPERTY_SCHEME_CHANGED" });
    await tx.propertySchemeLine.deleteMany({ where: { schemeId: id } });
    await tx.propertySchemeLine.createMany({
      data: body.lines.map(line => ({
        schemeId: id, ...line,
        fixedAmount: line.fixedAmount === undefined ? null : new Prisma.Decimal(line.fixedAmount),
        minimumAmount: line.minimumAmount === undefined ? null : new Prisma.Decimal(line.minimumAmount),
        suggestedAmount: line.suggestedAmount === undefined ? null : new Prisma.Decimal(line.suggestedAmount),
        maximumAmount: line.maximumAmount === undefined ? null : new Prisma.Decimal(line.maximumAmount)
      }))
    });
    await audit(tx, req.user!.id, "PROPERTY_SCHEME_UPDATED", "PropertyScheme", id, { planType: body.planType, lineCount: body.lines.length });
    return tx.propertyScheme.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { sequence: "asc" } } } });
  });
  return res.json({ scheme, message: "Property payment-plan template updated." });
}));

app.post("/api/property-schemes/:id/submit", authenticate, allow(...propertyAdminRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const scheme = await prisma.propertyScheme.findUnique({ where: { id }, include: { offering: { select: { status: true } } } });
  if (!scheme) return res.status(404).json({ error: { code: "PROPERTY_SCHEME_NOT_FOUND", message: "Property scheme was not found." } });
  if (scheme.offering.status !== PropertyOfferingStatus.APPROVED && scheme.offering.status !== PropertyOfferingStatus.PUBLISHED) return res.status(409).json({ error: { code: "PROPERTY_NOT_APPROVED", message: "The property offering must be approved before scheme review." } });
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyScheme.updateMany({ where: { id, status: { in: [PropertySchemeStatus.DRAFT, PropertySchemeStatus.REJECTED] } }, data: { status: PropertySchemeStatus.IN_REVIEW, reviewNotes: null, reviewedById: null, reviewedAt: null } });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_SCHEME_SUBMITTED", "PropertyScheme", id, {});
    return updated;
  });
  if (!result.count) return res.status(409).json({ error: { code: "PROPERTY_SCHEME_INVALID_TRANSITION", message: "Only draft or rejected schemes can be submitted for review." } });
  const saved = await prisma.propertyScheme.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { sequence: "asc" } } } });
  return res.json({ scheme: saved, message: "Property payment-plan template submitted for review." });
}));

app.post("/api/property-schemes/:id/review", authenticate, allow(...propertyReviewerRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const body = z.object({ decision: z.enum(["APPROVE", "REJECT"]), notes: z.string().trim().min(3).max(1000).optional() }).superRefine((value, ctx) => {
    if (value.decision === "REJECT" && !value.notes) ctx.addIssue({ code: "custom", message: "A reason is required when rejecting a property scheme.", path: ["notes"] });
  }).parse(req.body);
  const current = await prisma.propertyScheme.findUnique({ where: { id }, select: { id: true, createdById: true } });
  if (!current) return res.status(404).json({ error: { code: "PROPERTY_SCHEME_NOT_FOUND", message: "Property scheme was not found." } });
  if (current.createdById === req.user!.id) return res.status(403).json({ error: { code: "PROPERTY_SCHEME_MAKER_CANNOT_REVIEW", message: "The person who created this property scheme cannot review it." } });
  const status = body.decision === "APPROVE" ? PropertySchemeStatus.APPROVED : PropertySchemeStatus.REJECTED;
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyScheme.updateMany({ where: { id, status: PropertySchemeStatus.IN_REVIEW }, data: { status, reviewNotes: body.notes, reviewedById: req.user!.id, reviewedAt: new Date() } });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_SCHEME_REVIEWED", "PropertyScheme", id, { decision: body.decision, notes: body.notes });
    return updated;
  });
  if (!result.count) return res.status(409).json({ error: { code: "PROPERTY_SCHEME_NOT_AWAITING_REVIEW", message: "Only schemes awaiting review can be reviewed." } });
  const saved = await prisma.propertyScheme.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { sequence: "asc" } } } });
  return res.json({ scheme: saved, message: body.decision === "APPROVE" ? "Property scheme approved." : "Property scheme returned for correction." });
}));

app.post("/api/property-schemes/:id/publish", authenticate, allow(...propertyReviewerRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const scheme = await prisma.propertyScheme.findUnique({ where: { id }, include: { offering: { select: { status: true } } } });
  if (!scheme) return res.status(404).json({ error: { code: "PROPERTY_SCHEME_NOT_FOUND", message: "Property scheme was not found." } });
  if (scheme.offering.status !== PropertyOfferingStatus.PUBLISHED) return res.status(409).json({ error: { code: "PROPERTY_NOT_PUBLISHED", message: "Publish the property offering before publishing its payment scheme." } });
  const result = await prisma.$transaction(async tx => {
    const updated = await tx.propertyScheme.updateMany({ where: { id, status: PropertySchemeStatus.APPROVED }, data: { status: PropertySchemeStatus.PUBLISHED, publishedAt: new Date() } });
    if (updated.count) await audit(tx, req.user!.id, "PROPERTY_SCHEME_PUBLISHED", "PropertyScheme", id, {});
    return updated;
  });
  if (!result.count) return res.status(409).json({ error: { code: "PROPERTY_SCHEME_NOT_APPROVED", message: "Only approved property schemes can be published." } });
  const saved = await prisma.propertyScheme.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { sequence: "asc" } } } });
  return res.json({ scheme: saved, message: "Property payment plan published for customer viewing." });
}));

app.get("/api/projects", authenticate, asyncRoute(async (req, res) => {
  let where: Prisma.ProjectWhereInput;
  if (projectWideViewRoles.includes(req.user!.role)) where = {};
  else if (req.user!.role === UserRole.CUSTOMER) where = { OR: [{ customerId: req.user!.id }, { members: { some: { userId: req.user!.id } } }] };
  else if (req.user!.role === UserRole.BRANCH_MANAGER || req.user!.role === UserRole.BRANCH_PARTNER) {
    const branchIds = await userBranchIds(req.user!);
    where = { branchId: { in: branchIds } };
  } else where = { OR: [{ createdById: req.user!.id }, { members: { some: { userId: req.user!.id } } }] };
  if (req.user!.role === UserRole.BRANCH_PARTNER) {
    const projects = await prisma.project.findMany({
      where, orderBy: { updatedAt: "desc" },
      select: { id: true, code: true, name: true, location: true, status: true, branchId: true, createdAt: true, updatedAt: true }
    });
    return res.json({ projects });
  }
  const projects = await prisma.project.findMany({ where, orderBy: { updatedAt: "desc" }, include: { estimates: { where: req.user!.role === UserRole.CUSTOMER ? { status: { in: [EstimateStatus.SUBMITTED, EstimateStatus.APPROVED, EstimateStatus.SUPERSEDED, EstimateStatus.REJECTED] } } : undefined, orderBy: { version: "desc" }, take: 1, include: { lines: true } } } });
  return res.json({ projects });
}));

const customerAdminRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.SALES];
const invitationLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
app.get("/api/customers", authenticate, allow(...customerAdminRoles), asyncRoute(async (req, res) => {
  let customerIds: string[] | undefined;
  if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const branchIds = await userBranchIds(req.user!);
    const [branchProjects, branchInvitations] = await Promise.all([
      prisma.project.findMany({ where: { branchId: { in: branchIds } }, select: { customerId: true }, distinct: ["customerId"] }),
      prisma.customerInvitation.findMany({ where: { branchId: { in: branchIds }, user: { active: true, role: UserRole.CUSTOMER } }, select: { userId: true } })
    ]);
    customerIds = [...new Set([...branchProjects.map(project => project.customerId), ...branchInvitations.map(invitation => invitation.userId)])];
  }
  const customers = await prisma.user.findMany({
    where: { active: true, role: UserRole.CUSTOMER, ...(customerIds ? { id: { in: customerIds } } : {}) },
    select: { id: true, name: true, email: true, phone: true },
    orderBy: { name: "asc" }, take: 1000
  });
  return res.json({ customers });
}));
app.post("/api/customer-invitations", authenticate, allow(...customerAdminRoles), asyncRoute(async (req, res) => {
  const body = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    phone: z.string().trim().max(24).optional(),
    branchId: z.string().uuid().optional()
  }).parse(req.body);
  let invitationBranchId = body.branchId;
  if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const assignedBranches = await userBranchIds(req.user!);
    if (!invitationBranchId && assignedBranches.length === 1) invitationBranchId = assignedBranches[0];
    if (!invitationBranchId || !assignedBranches.includes(invitationBranchId)) return res.status(403).json({ error: { code: "BRANCH_SCOPE_REQUIRED", message: "Select a branch assigned to your account for this invitation." } });
  } else if (invitationBranchId) {
    if (!branchAdminRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ASSIGNMENT_RESTRICTED", message: "Only corporate branch administrators can assign an invitation to a branch." } });
    const activeBranch = await prisma.branch.findFirst({ where: { id: invitationBranchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] }, select: { id: true } });
    if (!activeBranch) return res.status(400).json({ error: { code: "ACTIVE_BRANCH_REQUIRED", message: "Select an active branch." } });
  }
  const email = body.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && (existing.active || existing.role !== UserRole.CUSTOMER)) return res.status(409).json({ error: { code: "CUSTOMER_EMAIL_ALREADY_REGISTERED", message: "This email already belongs to an active account." } });
  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const passwordHash = await bcrypt.hash(randomUUID() + randomUUID(), 12);
  const invitation = await prisma.$transaction(async tx => {
    const customer = existing
      ? await tx.user.update({ where: { id: existing.id }, data: { name: body.name, phone: body.phone, passwordHash, active: false } })
      : await tx.user.create({ data: { name: body.name, email, phone: body.phone, passwordHash, role: UserRole.CUSTOMER, active: false } });
    if (existing) await tx.customerInvitation.updateMany({ where: { userId: customer.id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    const created = await tx.customerInvitation.create({
      data: { userId: customer.id, invitedById: req.user!.id, email, branchId: invitationBranchId, tokenHash, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }
    });
    await audit(tx, req.user!.id, "CUSTOMER_INVITATION_CREATED", "CustomerInvitation", created.id, { email, userId: customer.id, branchId: invitationBranchId, expiresAt: created.expiresAt.toISOString() });
    return { id: created.id, email: customer.email, name: customer.name, expiresAt: created.expiresAt };
  });
  const base = (process.env.PUBLIC_APP_URL || "").replace(/\/+$/, "");
  const invitationUrl = base + "/accept-invitation.html?token=" + token;
  return res.status(201).json({ invitation, invitationUrl, message: "Customer invitation created. Share this one-time activation link with the customer; no email is sent automatically." });
}));
app.post("/api/public/customer-invitations/accept", invitationLimiter, asyncRoute(async (req, res) => {
  const body = z.object({
    token: z.string().regex(/^[a-f0-9]{64}$/i),
    password: z.string().min(12).max(128)
  }).parse(req.body);
  const tokenHash = createHash("sha256").update(body.token).digest("hex");
  const invitation = await prisma.customerInvitation.findFirst({
    where: { tokenHash, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    include: { user: true }
  });
  if (!invitation || invitation.user.active || invitation.user.role !== UserRole.CUSTOMER) return res.status(400).json({ error: { code: "INVITATION_INVALID_OR_EXPIRED", message: "This invitation is invalid, expired or already used. Contact the Sanora team for a new invitation." } });
  const passwordHash = await bcrypt.hash(body.password, 12);
  await prisma.$transaction(async tx => {
    const acceptedAt = new Date();
    const claimed = await tx.customerInvitation.updateMany({ where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: acceptedAt } }, data: { acceptedAt } });
    if (!claimed.count) throw Object.assign(new Error("This invitation has already been used or expired."), { status: 409, code: "INVITATION_ALREADY_USED" });
    const activated = await tx.user.updateMany({ where: { id: invitation.userId, active: false, role: UserRole.CUSTOMER }, data: { passwordHash, active: true } });
    if (!activated.count) throw Object.assign(new Error("This customer account is already active. Please sign in."), { status: 409, code: "CUSTOMER_ALREADY_ACTIVE" });
    await audit(tx, invitation.userId, "CUSTOMER_ACCOUNT_ACTIVATED", "User", invitation.userId, { invitationId: invitation.id });
    if (invitation.invitedById !== invitation.userId) await notify(tx, {
      recipientId: invitation.invitedById, actorId: invitation.userId, type: NotificationType.GENERAL,
      title: "Customer account activated", message: invitation.user.name + " has activated their Sanora customer account.",
      entityType: "CustomerInvitation", entityId: invitation.id
    });
  });
  return res.json({ message: "Your Sanora customer account is active. You can now sign in." });
}));

app.post("/api/projects", authenticate, allow(...customerAdminRoles), asyncRoute(async (req, res) => {
  const body = z.object({ name: z.string().min(2).max(120), customerId: z.string().uuid(), location: z.string().max(180).optional(), description: z.string().max(2000).optional(), branchId: z.string().uuid().optional() }).parse(req.body);
  const customer = await prisma.user.findFirst({ where: { id: body.customerId, role: UserRole.CUSTOMER, active: true }, select: { id: true } });
  if (!customer) return res.status(400).json({ error: { code: "ACTIVE_CUSTOMER_REQUIRED", message: "Select a customer who has activated their account." } });
  let branchId = body.branchId;
  if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const assignedBranches = await userBranchIds(req.user!);
    if (!branchId && assignedBranches.length === 1) branchId = assignedBranches[0];
    if (!branchId || !assignedBranches.includes(branchId)) return res.status(403).json({ error: { code: "BRANCH_SCOPE_REQUIRED", message: "Select a branch assigned to your account." } });
  } else if (branchId) {
    if (!branchAdminRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "BRANCH_ASSIGNMENT_RESTRICTED", message: "Only corporate branch administrators can assign a project to a branch." } });
    const branchRecord = await prisma.branch.findFirst({ where: { id: branchId, status: BranchStatus.ACTIVE, startDate: { lte: new Date() }, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] }, select: { id: true } });
    if (!branchRecord) return res.status(400).json({ error: { code: "ACTIVE_BRANCH_REQUIRED", message: "Select an active branch." } });
  }
  const code = "SNR-" + new Date().getFullYear().toString().slice(-2) + "-" + randomUUID().slice(0, 6).toUpperCase();
  const project = await prisma.$transaction(async tx => {
    const p = await tx.project.create({ data: { ...body, branchId, code, createdById: req.user!.id } });
    if (branchId) {
      const attribution = await tx.branchAttribution.create({ data: { branchId, sourceType: BranchAttributionSource.PROJECT, sourceId: p.id, assignedById: req.user!.id, notes: "Assigned during project creation." } });
      await audit(tx, req.user!.id, "PROJECT_BRANCH_ATTRIBUTED", "Project", p.id, { branchId, attributionId: attribution.id });
    }
    await tx.projectMember.create({ data: { projectId: p.id, userId: body.customerId, access: "VIEW" } });
    await tx.projectMember.create({ data: { projectId: p.id, userId: req.user!.id, access: "MANAGE" } });
    await audit(tx, req.user!.id, "PROJECT_CREATED", "Project", p.id, { code, customerId: body.customerId });
    return p;
  });
  return res.status(201).json({ project });
}));

app.post("/api/projects/:id/status", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const body = z.object({ status: z.enum(["ENQUIRY","ESTIMATION","AWAITING_APPROVAL","PLANNING","IN_PROGRESS","ON_HOLD","HANDOVER","COMPLETED","CANCELLED"]) }).parse(req.body);
  const project = await prisma.project.findUnique({ where: { id: routeParam(req, "id") } });
  if (!project || !(await projectAccess(req.user!, project.id, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  validateProjectTransition(project.status, body.status, req.user!.id, true);
  const updated = await prisma.$transaction(async tx => {
    const p = await tx.project.update({ where: { id: project.id }, data: { status: body.status } });
    await audit(tx, req.user!.id, "PROJECT_STATUS_CHANGED", "Project", p.id, { from: project.status, to: body.status });
    return p;
  });
  return res.json({ project: updated });
}));
app.get("/api/projects/:id", authenticate, asyncRoute(async (req, res) => {
  if (!(await projectAccess(req.user!, routeParam(req, "id")))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  if (req.user!.role === UserRole.BRANCH_PARTNER) {
    const project = await prisma.project.findUnique({
      where: { id: routeParam(req, "id") },
      select: { id: true, code: true, name: true, location: true, status: true, branchId: true, createdAt: true, updatedAt: true }
    });
    if (!project) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
    return res.json({ project });
  }
  const project = await prisma.project.findUnique({ where: { id: routeParam(req, "id") }, include: { estimates: { where: req.user!.role === UserRole.CUSTOMER ? { status: { in: [EstimateStatus.SUBMITTED, EstimateStatus.APPROVED, EstimateStatus.SUPERSEDED, EstimateStatus.REJECTED] } } : undefined, orderBy: { version: "desc" }, include: { lines: true } }, commitments: true } });
  if (!project) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  return res.json({ project });
}));

const lineSchema = z.object({
  category: z.enum(["MATERIAL", "LABOUR", "SERVICE", "OTHER"]),
  description: z.string().min(2).max(240),
  specification: z.string().max(500).optional(),
  quantity: z.number().positive().max(1_000_000),
  unit: z.string().min(1).max(24),
  unitRate: z.number().nonnegative().max(1_000_000_000)
});
app.post("/api/projects/:id/estimates", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const body = z.object({ title: z.string().min(2).max(160), assumptions: z.string().max(4000).optional(), exclusions: z.string().max(4000).optional(), validUntil: z.string().datetime().optional(), lines: z.array(lineSchema).min(1).max(500) }).parse(req.body);
  const project = await prisma.project.findUnique({ where: { id: routeParam(req, "id") } });
  if (!project || !(await projectAccess(req.user!, project.id, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const estimate = await prisma.$transaction(async tx => {
    const last = await tx.estimate.findFirst({ where: { projectId: project.id }, orderBy: { version: "desc" } });
    const created = await tx.estimate.create({ data: {
      projectId: project.id, version: (last?.version || 0) + 1, title: body.title,
      assumptions: body.assumptions, exclusions: body.exclusions,
      validUntil: body.validUntil ? new Date(body.validUntil) : undefined, createdById: req.user!.id,
      lines: { create: body.lines.map(l => ({ ...l, quantity: money(l.quantity), unitRate: money(l.unitRate) })) }
    }, include: { lines: true } });
    await audit(tx, req.user!.id, "ESTIMATE_CREATED", "Estimate", created.id, { projectId: project.id, version: created.version });
    return created;
  });
  const total = estimateProjectTotal(estimate.lines.map(line => ({ quantity: line.quantity.toString(), unitRate: line.unitRate.toString() })));
  return res.status(201).json({ estimate, indicativeTotal: total.totalRupees, currency: total.currency, disclaimer: "Indicative estimate only; actual material and labour costs may vary with approved scope, quantities, specifications, site conditions and prevailing rates." });
}));
app.post("/api/estimates/:id/submit", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const estimate = await prisma.estimate.findUnique({ where: { id: routeParam(req, "id") } });
  if (!estimate || !(await projectAccess(req.user!, estimate.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "ESTIMATE_NOT_FOUND", message: "Estimate was not found." } });
  if (estimate.status !== EstimateStatus.DRAFT) return res.status(409).json({ error: { code: "ESTIMATE_NOT_DRAFT", message: "Only a draft estimate can be submitted." } });
  const updated = await prisma.$transaction(async tx => {
    const submitted = await tx.estimate.update({ where: { id: estimate.id }, data: { status: EstimateStatus.SUBMITTED } });
    await audit(tx, req.user!.id, "ESTIMATE_SUBMITTED", "Estimate", submitted.id, { projectId: submitted.projectId, version: submitted.version });
    return submitted;
  });
  return res.json({ estimate: updated });
}));
app.post("/api/estimates/:id/approve", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const estimateForAccess = await prisma.estimate.findUnique({ where: { id: routeParam(req, "id") } });
  if (!estimateForAccess || !(await projectAccess(req.user!, estimateForAccess.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "ESTIMATE_NOT_FOUND", message: "Estimate was not found." } });
  const estimate = await prisma.$transaction(async tx => {
    const current = await tx.estimate.findUnique({ where: { id: routeParam(req, "id") } });
    if (!current || current.status !== EstimateStatus.SUBMITTED) throw Object.assign(new Error("Only a submitted estimate can be approved."), { status: 409, code: "ESTIMATE_NOT_SUBMITTED" });
    await tx.estimate.updateMany({ where: { projectId: current.projectId, status: EstimateStatus.APPROVED }, data: { status: EstimateStatus.SUPERSEDED } });
    const updated = await tx.estimate.update({ where: { id: current.id }, data: { status: EstimateStatus.APPROVED, approvedAt: new Date() } });
    await audit(tx, req.user!.id, "ESTIMATE_APPROVED", "Estimate", updated.id, { projectId: current.projectId });
    const project = await tx.project.findUnique({ where: { id: current.projectId }, select: { customerId: true, code: true } });
    if (project?.customerId && project.customerId !== req.user!.id) await notify(tx, {
      recipientId: project.customerId, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.ESTIMATE_APPROVED,
      title: "Indicative estimate ready for your response",
      message: "Estimate v" + updated.version + " for project " + project.code + " is approved by Sanora and ready for your acknowledgement or feedback.",
      entityType: "Estimate", entityId: updated.id
    });
    return updated;
  });
  return res.json({ estimate });
}));


app.post("/api/estimates/:id/customer-response", authenticate, allow(UserRole.CUSTOMER), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.estimate.findUnique({
    where: { id },
    include: { project: { select: { id: true, customerId: true, createdById: true, code: true } } }
  });
  if (!current || current.project.customerId !== req.user!.id) return res.status(404).json({ error: { code: "ESTIMATE_NOT_FOUND", message: "Estimate was not found." } });
  if (current.status !== EstimateStatus.APPROVED) return res.status(409).json({ error: { code: "ESTIMATE_NOT_READY_FOR_CUSTOMER", message: "The estimate must be approved by Sanora before you can respond." } });
  if (current.customerDecision) return res.status(409).json({ error: { code: "ESTIMATE_ALREADY_RESPONDED", message: "You have already responded to this estimate version." } });
  const body = z.object({
    decision: z.nativeEnum(EstimateCustomerDecision),
    notes: z.string().trim().max(1000).optional()
  }).parse(req.body);
  if (body.decision === EstimateCustomerDecision.DECLINED && !body.notes) return res.status(400).json({ error: { code: "DECLINE_REASON_REQUIRED", message: "Please add a short note explaining what needs to change." } });
  await prisma.$transaction(async tx => {
    const changed = await tx.estimate.updateMany({
      where: { id, status: EstimateStatus.APPROVED, customerDecision: null },
      data: { customerDecision: body.decision, customerDecisionAt: new Date(), customerDecisionById: req.user!.id, customerDecisionNotes: body.notes }
    });
    if (!changed.count) throw Object.assign(new Error("This estimate has already received a customer response."), { status: 409, code: "ESTIMATE_ALREADY_RESPONDED" });
    await audit(tx, req.user!.id, body.decision === EstimateCustomerDecision.ACCEPTED ? "CUSTOMER_ACCEPTED_INDICATIVE_ESTIMATE" : "CUSTOMER_DECLINED_INDICATIVE_ESTIMATE", "Estimate", id, {
      projectId: current.projectId, version: current.version, decision: body.decision, notes: body.notes ?? null
    });
    const recipients = new Set([current.createdById, current.project.createdById].filter(value => value !== req.user!.id));
    for (const recipientId of recipients) await notify(tx, {
      recipientId, actorId: req.user!.id, projectId: current.projectId,
      type: body.decision === EstimateCustomerDecision.ACCEPTED ? NotificationType.ESTIMATE_ACCEPTED : NotificationType.ESTIMATE_DECLINED,
      title: body.decision === EstimateCustomerDecision.ACCEPTED ? "Customer acknowledged estimate" : "Customer requested estimate changes",
      message: "Customer " + (body.decision === EstimateCustomerDecision.ACCEPTED ? "acknowledged" : "declined") + " indicative estimate v" + current.version + " for project " + current.project.code + ".",
      entityType: "Estimate", entityId: id
    });
  });
  return res.json({ message: body.decision === EstimateCustomerDecision.ACCEPTED
    ? "Your acknowledgement has been recorded. The estimate remains indicative and does not create a fixed-price contract."
    : "Your feedback has been sent to the Sanora team. The estimate remains unchanged until a revised version is issued." });
}));

const ledgerSchema = z.object({
  type: z.enum(["TOP_UP", "MATERIAL_EXPENSE", "LABOUR_EXPENSE", "OTHER_EXPENSE", "REFUND"]),
  amount: z.number().positive().max(1_000_000_000),
  description: z.string().min(3).max(500),
  reference: z.string().max(120).optional(),
  vendorOrWorker: z.string().max(180).optional(),
  quantity: z.number().positive().optional(),
  unit: z.string().max(24).optional(),
  unitRate: z.number().nonnegative().optional(),
  invoiceNumber: z.string().max(100).optional(),
  evidenceUrl: z.string().url().optional()
});
app.post("/api/projects/:id/ledger", authenticate, asyncRoute(async (req, res) => {
  const body = ledgerSchema.parse(req.body);
  const projectId = routeParam(req, "id");
  if (body.type === "TOP_UP") {
    return res.status(409).json({ error: { code: "USE_TOP_UP_RECONCILIATION", message: "Top-ups must be created through the customer submission and finance reconciliation workflow." } });
  }
  if (!(await projectAccess(req.user!, projectId, req.user!.role === UserRole.CUSTOMER ? "VIEW" : "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  if (req.user!.role === UserRole.CUSTOMER) return res.status(403).json({ error: { code: "CUSTOMER_LEDGER_RESTRICTED", message: "Customers submit payment details through the top-up reconciliation workflow. Expense entries are recorded by authorised project staff." } });
  if (body.type === "REFUND" && !financeRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "FINANCE_APPROVAL_REQUIRED", message: "Only finance-authorised users can submit project refunds." } });
  if (!expenseRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "STAFF_ROLE_REQUIRED", message: "Only authorised project or finance staff can submit expenses." } });
  const key = req.header("Idempotency-Key");
  if (!key || key.length < 8 || key.length > 120) return res.status(400).json({ error: { code: "IDEMPOTENCY_KEY_REQUIRED", message: "Provide a unique Idempotency-Key header for this transaction." } });
  const entry = await prisma.$transaction(async tx => {
    const exists = await tx.ledgerEntry.findUnique({ where: { idempotencyKey: key } });
    if (exists) {
      if (exists.projectId !== projectId || exists.createdById !== req.user!.id) {
        throw Object.assign(new Error("This idempotency key has already been used for another request."), { status: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });
      }
      return exists;
    }
    const created = await tx.ledgerEntry.create({ data: {
      projectId, type: body.type as LedgerType, amount: money(body.amount),
      description: body.description, reference: body.reference, vendorOrWorker: body.vendorOrWorker,
      quantity: body.quantity === undefined ? undefined : money(body.quantity),
      unit: body.unit, unitRate: body.unitRate === undefined ? undefined : money(body.unitRate),
      invoiceNumber: body.invoiceNumber, evidenceUrl: body.evidenceUrl,
      idempotencyKey: key, createdById: req.user!.id,
      status: body.type === "TOP_UP" ? LedgerStatus.PENDING : LedgerStatus.PENDING
    } });
    await audit(tx, req.user!.id, "LEDGER_ENTRY_SUBMITTED", "LedgerEntry", created.id, { projectId, type: body.type, amount: body.amount });
    return created;
  });
  return res.status(201).json({ entry, message: "Entry submitted. It will affect the project balance only after authorised verification and posting." });
}));
app.post("/api/ledger/:id/approve", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const entryForAccess = await prisma.ledgerEntry.findUnique({ where: { id: routeParam(req, "id") } });
  if (!entryForAccess || !(await projectAccess(req.user!, entryForAccess.projectId))) return res.status(404).json({ error: { code: "LEDGER_ENTRY_NOT_FOUND", message: "Ledger entry was not found." } });
  const entry = await prisma.$transaction(async tx => {
    const current = await tx.ledgerEntry.findUnique({ where: { id: routeParam(req, "id") } });
    if (!current || current.status !== LedgerStatus.PENDING) throw Object.assign(new Error("This entry is not awaiting approval."), { status: 409, code: "LEDGER_NOT_PENDING" });
    if (!isMakerCheckerValid(current.createdById, req.user!.id)) throw Object.assign(new Error("The person who submitted an expense cannot approve the same expense."), { status: 403, code: "EXPENSE_SELF_APPROVAL_BLOCKED" });
    const claimed = await tx.ledgerEntry.updateMany({ where: { id: current.id, status: LedgerStatus.PENDING }, data: { status: LedgerStatus.APPROVED, approvedById: req.user!.id, approvedAt: new Date() } });
    if (claimed.count !== 1) throw Object.assign(new Error("This expense was already reviewed by another Finance user."), { status: 409, code: "LEDGER_ALREADY_REVIEWED" });
    const updated = await tx.ledgerEntry.findUniqueOrThrow({ where: { id: current.id } });
    await audit(tx, req.user!.id, "LEDGER_ENTRY_APPROVED", "LedgerEntry", updated.id, { projectId: current.projectId });
    if (current.createdById !== req.user!.id) await notify(tx, {
      recipientId: current.createdById, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.EXPENSE_APPROVED,
      title: "Expense approved", message: "Your submitted expense has been approved and is awaiting posting.",
      entityType: "LedgerEntry", entityId: current.id
    });
    return updated;
  });
  return res.json({ entry });
}));
app.post("/api/ledger/:id/post", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const entry = await prisma.$transaction(async tx => {
    const current = await tx.ledgerEntry.findUnique({ where: { id: routeParam(req, "id") } });
    if (!current || current.status !== LedgerStatus.APPROVED) throw Object.assign(new Error("Only an approved entry can be posted."), { status: 409, code: "LEDGER_NOT_APPROVED" });
    if (!current.approvedById || !isMakerCheckerValid(current.approvedById, req.user!.id)) throw Object.assign(new Error("A different Finance user must post an expense after approval."), { status: 403, code: "EXPENSE_POSTER_MUST_DIFFER_FROM_APPROVER" });
    const claimed = await tx.ledgerEntry.updateMany({ where: { id: current.id, status: LedgerStatus.APPROVED, approvedById: current.approvedById }, data: { status: LedgerStatus.POSTED, postedAt: new Date() } });
    if (claimed.count !== 1) throw Object.assign(new Error("This expense was already posted by another Finance user."), { status: 409, code: "LEDGER_ALREADY_POSTED" });
    const posted = await tx.ledgerEntry.findUniqueOrThrow({ where: { id: current.id } });
    await audit(tx, req.user!.id, "LEDGER_ENTRY_POSTED", "LedgerEntry", posted.id, { projectId: current.projectId });
    if (current.createdById !== req.user!.id) await notify(tx, {
      recipientId: current.createdById, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.EXPENSE_POSTED,
      title: "Expense posted", message: "Your expense has been posted to the project ledger.",
      entityType: "LedgerEntry", entityId: current.id
    });
    return posted;
  });
  return res.json({ entry, message: "Entry posted to the project ledger." });
}));

async function buildProjectStatement(projectId: string, user: AuthUser) {
  const customer = user.role === UserRole.CUSTOMER;
  const [project, entries, commitments, topUps] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, code: true, name: true, location: true, status: true, updatedAt: true,
        estimates: { where: { status: EstimateStatus.APPROVED }, orderBy: { version: "desc" }, take: 1, include: { lines: true } }
      }
    }),
    prisma.ledgerEntry.findMany({ where: { projectId, status: LedgerStatus.POSTED }, orderBy: { postedAt: "desc" } }),
    prisma.commitment.findMany({ where: { projectId, status: { in: ["OPEN", "PARTIALLY_FULFILLED"] } } }),
    prisma.topUpRequest.findMany({
      where: { projectId, ...(customer ? { requestedById: user.id } : {}) },
      select: { amount: true, paymentMode: true, reference: true, status: true, submittedAt: true, reviewedAt: true, reviewReason: true },
      orderBy: { submittedAt: "desc" }
    })
  ]);
  if (!project) return null;
  const summary = calculateProjectBalance(entries.filter(e => e.type !== LedgerType.REVERSAL).map(e => ({ type: e.type as PostedLedgerLine["type"], amount: e.amount })), commitments);
  const approved = project.estimates[0];
  const estimateTotal = approved ? approved.lines.reduce((total, line) => total.plus(money(line.quantity).mul(money(line.unitRate))), money(0)) : null;
  const variance = estimateTotal ? money(summary.actualExpenses).minus(estimateTotal) : null;
  return {
    project: { id: project.id, code: project.code, name: project.name, location: project.location, status: project.status, updatedAt: project.updatedAt },
    estimate: approved ? { version: approved.version, total: estimateTotal!.toFixed(2), indicative: true } : null,
    summary: {
      currency: "INR", ...summary,
      estimateVariance: variance?.toFixed(2) ?? null,
      estimatePosition: variance === null ? "NOT_APPROVED" : variance.gt(0) ? "ABOVE_INDICATIVE_ESTIMATE" : "AT_OR_BELOW_INDICATIVE_ESTIMATE"
    },
    transactions: entries.filter(e => e.type !== LedgerType.REVERSAL).map(entry => ({
      date: entry.postedAt, type: entry.type, description: entry.description, reference: entry.reference, amount: entry.amount.toFixed(2)
    })),
    topUpRequests: topUps.map(request => ({ ...request, amount: request.amount.toFixed(2) }))
  };
}
app.get("/api/projects/:id/statement", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const statement = await buildProjectStatement(projectId, req.user!);
  return res.json({ statement, note: "The plan-based estimate is indicative, not a fixed-price commitment. Only posted ledger entries affect actual expenses and available funds." });
}));
app.get("/api/projects/:id/statement.csv", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const statement = await buildProjectStatement(projectId, req.user!);
  if (!statement) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const csvCell = (value: unknown) => { const text = String(value ?? ""); const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text; return '"' + safe.replace(/"/g, '""') + '"'; };
  const rows: unknown[][] = [
    ["Sanora Spaces — Project Statement"],
    ["Project", statement.project.name],
    ["Project code", statement.project.code],
    ["Location", statement.project.location],
    ["Status", statement.project.status],
    ["Estimate type", "Indicative plan-based estimate; not a fixed-price commitment"],
    ["Approved estimate", statement.estimate?.total ?? "Not approved"],
    ["Funds received", statement.summary.fundsReceived],
    ["Actual expenses", statement.summary.actualExpenses],
    ["Refunds", statement.summary.refunds],
    ["Available funds", statement.summary.availableFunds],
    ["Pending commitments", statement.summary.pendingCommitments],
    ["Projected after commitments", statement.summary.projectedAfterCommitments],
    ["Actual expense variance vs indicative estimate", statement.summary.estimateVariance ?? "Not available"],
    [],
    ["Posted transactions"],
    ["Date", "Type", "Description", "Reference", "Amount"]
  ];
  statement.transactions.forEach(entry => rows.push([entry.date ? new Date(entry.date).toISOString() : "", entry.type, entry.description, entry.reference, entry.amount]));
  rows.push([], ["Customer top-up submissions"], ["Submitted date", "Payment mode", "Reference", "Status", "Amount", "Review reason"]);
  statement.topUpRequests.forEach(item => rows.push([new Date(item.submittedAt).toISOString(), item.paymentMode, item.reference, item.status, item.amount, item.reviewReason]));
  const csv = rows.map(row => row.map(csvCell).join(",")).join("\r\n");
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: "PROJECT_STATEMENT_EXPORTED", entityType: "Project", entityId: projectId, metadata: { projectCode: statement.project.code, transactionCount: statement.transactions.length } } });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=\"sanora-" + statement.project.code.replace(/[^a-zA-Z0-9_-]/g, "_") + "-statement.csv\"");
  return res.send("\uFEFF" + csv);
}));

app.get("/api/projects/:id/ledger", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const [entries, commitments] = await Promise.all([
    prisma.ledgerEntry.findMany({ where: { projectId, status: LedgerStatus.POSTED }, orderBy: { postedAt: "desc" } }),
    prisma.commitment.findMany({ where: { projectId, status: { in: ["OPEN", "PARTIALLY_FULFILLED"] } } })
  ]);
  const summary = calculateProjectBalance(entries.filter(e => e.type !== LedgerType.REVERSAL).map(e => ({ type: e.type as PostedLedgerLine["type"], amount: e.amount })), commitments);
  return res.json({ entries, summary: { currency: "INR", ...summary }, note: "Only posted ledger entries affect actual balances. Pending commitments are shown separately and are not double-deducted from actual expenses." });
}));

const topUpRequestSchema = z.object({
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Enter an amount with up to two decimal places.").transform(value => money(value)).refine(value => value.gt(0) && value.lte(100000000), "Enter a valid top-up amount."),
  paymentMode: z.enum(["UPI", "BANK_TRANSFER", "CHEQUE", "CASH", "OTHER"]),
  reference: z.string().trim().min(3).max(120),
  notes: z.string().trim().max(500).optional()
});
app.get("/api/projects/:id/top-ups", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const customer = req.user!.role === UserRole.CUSTOMER;
  const topUps = await prisma.topUpRequest.findMany({
    where: { projectId, ...(customer ? { requestedById: req.user!.id } : {}) },
    include: { requestedBy: { select: { id: true, name: true } }, reviewedBy: { select: { id: true, name: true } } },
    orderBy: { submittedAt: "desc" }, take: 100
  });
  return res.json({ topUps });
}));
app.post("/api/projects/:id/top-ups", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role !== UserRole.CUSTOMER) return res.status(403).json({ error: { code: "CUSTOMER_ROLE_REQUIRED", message: "Only the assigned customer can submit a project top-up notification." } });
  const projectId = routeParam(req, "id");
  const project = await prisma.project.findFirst({ where: { id: projectId, customerId: req.user!.id }, select: { id: true } });
  if (!project) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = topUpRequestSchema.parse(req.body);
  let request;
  try {
    request = await prisma.$transaction(async tx => {
      const created = await tx.topUpRequest.create({ data: {
        projectId, requestedById: req.user!.id, amount: body.amount, paymentMode: body.paymentMode,
        reference: body.reference, notes: body.notes
      } });
      await audit(tx, req.user!.id, "CUSTOMER_TOP_UP_SUBMITTED", "TopUpRequest", created.id, { projectId, amount: body.amount.toFixed(2), paymentMode: body.paymentMode });
      return created;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: { code: "PAYMENT_REFERENCE_ALREADY_SUBMITTED", message: "This payment reference has already been submitted for this project." } });
    }
    throw error;
  }
  return res.status(201).json({ topUp: request, message: "Payment details submitted for reconciliation. Your project balance will update only after Finance verifies the receipt." });
}));
app.post("/api/top-ups/:id/reconcile", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const body = z.object({
    decision: z.enum(["CONFIRM", "REJECT"]),
    reason: z.string().trim().min(3).max(500).optional()
  }).superRefine((value, ctx) => {
    if (value.decision === "REJECT" && !value.reason) ctx.addIssue({ code: "custom", message: "A reason is required when rejecting a top-up.", path: ["reason"] });
  }).parse(req.body);
  const topUp = await prisma.topUpRequest.findUnique({ where: { id: routeParam(req, "id") } });
  if (!topUp || !(await projectAccess(req.user!, topUp.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "TOP_UP_NOT_FOUND", message: "Top-up request was not found." } });
  const result = await prisma.$transaction(async tx => {
    const claimed = await tx.topUpRequest.updateMany({
      where: { id: topUp.id, status: TopUpRequestStatus.SUBMITTED },
      data: { status: body.decision === "CONFIRM" ? TopUpRequestStatus.CONFIRMED : TopUpRequestStatus.REJECTED, reviewedById: req.user!.id, reviewedAt: new Date(), reviewReason: body.reason }
    });
    if (claimed.count !== 1) throw Object.assign(new Error("This top-up has already been reviewed."), { status: 409, code: "TOP_UP_ALREADY_REVIEWED" });
    let ledgerEntry = null;
    if (body.decision === "CONFIRM") {
      const now = new Date();
      ledgerEntry = await tx.ledgerEntry.create({ data: {
        projectId: topUp.projectId, type: LedgerType.TOP_UP, status: LedgerStatus.POSTED,
        amount: topUp.amount, description: "Customer project top-up — finance reconciled",
        reference: topUp.reference, idempotencyKey: "top-up-request:" + topUp.id,
        createdById: topUp.requestedById, approvedById: req.user!.id, approvedAt: now, postedAt: now
      } });
      await tx.topUpRequest.update({ where: { id: topUp.id }, data: { ledgerEntryId: ledgerEntry.id } });
    }
    await audit(tx, req.user!.id, body.decision === "CONFIRM" ? "CUSTOMER_TOP_UP_RECONCILED" : "CUSTOMER_TOP_UP_REJECTED", "TopUpRequest", topUp.id, {
      projectId: topUp.projectId, amount: topUp.amount.toFixed(2), ledgerEntryId: ledgerEntry?.id, reason: body.reason
    });
    await notify(tx, {
      recipientId: topUp.requestedById, actorId: req.user!.id, projectId: topUp.projectId,
      type: body.decision === "CONFIRM" ? NotificationType.TOP_UP_CONFIRMED : NotificationType.TOP_UP_REJECTED,
      title: body.decision === "CONFIRM" ? "Project top-up confirmed" : "Project top-up rejected",
      message: body.decision === "CONFIRM" ? "Your payment reference " + topUp.reference + " was verified and posted to the project ledger." : "Your payment reference " + topUp.reference + " was rejected. " + (body.reason || ""),
      entityType: "TopUpRequest", entityId: topUp.id
    });
    return { ledgerEntry };
  });
  return res.json({ topUp: { id: topUp.id, status: body.decision === "CONFIRM" ? TopUpRequestStatus.CONFIRMED : TopUpRequestStatus.REJECTED, ledgerEntryId: result.ledgerEntry?.id || null }, message: body.decision === "CONFIRM" ? "Payment reconciled and posted to the project ledger." : "Top-up request rejected with a recorded reason." });
}));

app.post("/api/projects/:id/commitments", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const body = z.object({ description: z.string().min(3).max(300), vendor: z.string().max(180).optional(), amount: z.number().positive(), reference: z.string().max(120).optional() }).parse(req.body);
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const commitment = await prisma.commitment.create({ data: { projectId, ...body, amount: money(body.amount) } });
  return res.status(201).json({ commitment });
}));


const vendorSchema = z.object({
  name: z.string().min(2).max(180),
  contactName: z.string().max(120).optional(),
  phone: z.string().max(30).optional(),
  email: z.string().email().optional(),
  gstin: z.string().max(20).optional(),
  address: z.string().max(500).optional()
});
app.get("/api/vendors", authenticate, allowView(...[...staffRoles, UserRole.AUDITOR]), asyncRoute(async (_req, res) => {
  const vendors = await prisma.vendor.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  return res.json({ vendors });
}));
app.post("/api/vendors", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.PROCUREMENT), asyncRoute(async (req, res) => {
  const body = vendorSchema.parse(req.body);
  const vendor = await prisma.vendor.create({ data: body });
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: "VENDOR_CREATED", entityType: "Vendor", entityId: vendor.id, metadata: { name: vendor.name } } });
  return res.status(201).json({ vendor });
}));

const purchaseOrderLineSchema = z.object({
  description: z.string().min(2).max(240),
  specification: z.string().max(500).optional(),
  quantity: z.number().positive().max(1_000_000),
  unit: z.string().min(1).max(24),
  unitRate: z.number().nonnegative().max(1_000_000_000)
});
app.get("/api/projects/:id/purchase-orders", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const purchaseOrders = await prisma.purchaseOrder.findMany({ where: { projectId }, include: { vendor: true, lines: true, receipts: true }, orderBy: { createdAt: "desc" } });
  return res.json({ purchaseOrders });
}));
app.post("/api/projects/:id/purchase-orders", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.PROCUREMENT), asyncRoute(async (req, res) => {
  const body = z.object({ vendorId: z.string().uuid(), notes: z.string().max(2000).optional(), lines: z.array(purchaseOrderLineSchema).min(1).max(200) }).parse(req.body);
  const projectId = routeParam(req, "id");
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project || !(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const vendor = await prisma.vendor.findFirst({ where: { id: body.vendorId, active: true } });
  if (!vendor) return res.status(404).json({ error: { code: "VENDOR_NOT_FOUND", message: "Select an active vendor." } });
  const subtotal = body.lines.reduce((sum, line) => sum.plus(money(line.quantity).mul(money(line.unitRate))), new Prisma.Decimal(0));
  const orderNumber = "SNR-PO-" + new Date().getFullYear().toString().slice(-2) + "-" + randomUUID().slice(0, 8).toUpperCase();
  const purchaseOrder = await prisma.$transaction(async tx => {
    const po = await tx.purchaseOrder.create({ data: {
      projectId, vendorId: vendor.id, orderNumber, notes: body.notes, subtotal,
      createdById: req.user!.id,
      lines: { create: body.lines.map(line => ({ ...line, quantity: money(line.quantity), unitRate: money(line.unitRate) })) }
    }, include: { vendor: true, lines: true } });
    await audit(tx, req.user!.id, "PURCHASE_ORDER_CREATED", "PurchaseOrder", po.id, { projectId, orderNumber, subtotal: subtotal.toFixed(2) });
    return po;
  });
  return res.status(201).json({ purchaseOrder, message: "Purchase order created as draft. Submit it for approval before sending it to the vendor." });
}));
app.post("/api/purchase-orders/:id/submit", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.PROCUREMENT), asyncRoute(async (req, res) => {
  const po = await prisma.purchaseOrder.findUnique({ where: { id: routeParam(req, "id") } });
  if (!po || !(await projectAccess(req.user!, po.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PURCHASE_ORDER_NOT_FOUND", message: "Purchase order was not found." } });
  if (po.status !== PurchaseOrderStatus.DRAFT) return res.status(409).json({ error: { code: "PURCHASE_ORDER_NOT_DRAFT", message: "Only a draft purchase order can be submitted." } });
  const updated = await prisma.$transaction(async tx => {
    // Claim the DRAFT -> SUBMITTED transition atomically. A read-then-update
    // alone allows two concurrent submit requests to both report success.
    const claimed = await tx.purchaseOrder.updateMany({
      where: { id: po.id, status: PurchaseOrderStatus.DRAFT },
      data: { status: PurchaseOrderStatus.SUBMITTED }
    });
    if (claimed.count !== 1) throw Object.assign(new Error("This purchase order has already been submitted or reviewed."), {
      status: 409, code: "PURCHASE_ORDER_ALREADY_SUBMITTED"
    });
    const value = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    await audit(tx, req.user!.id, "PURCHASE_ORDER_SUBMITTED", "PurchaseOrder", po.id, { orderNumber: po.orderNumber });
    return value;
  });
  return res.json({ purchaseOrder: updated, message: "Purchase order submitted for independent Finance approval." });
}));
app.post("/api/purchase-orders/:id/approve", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const po = await prisma.purchaseOrder.findUnique({ where: { id: routeParam(req, "id") } });
  if (!po || !(await projectAccess(req.user!, po.projectId))) return res.status(404).json({ error: { code: "PURCHASE_ORDER_NOT_FOUND", message: "Purchase order was not found." } });
  if (po.status !== PurchaseOrderStatus.SUBMITTED) return res.status(409).json({ error: { code: "PURCHASE_ORDER_NOT_SUBMITTED", message: "Only a submitted purchase order can be approved." } });
  if (!isMakerCheckerValid(po.createdById, req.user!.id)) return res.status(403).json({ error: { code: "PURCHASE_ORDER_SELF_APPROVAL_BLOCKED", message: "The person who created a purchase order cannot approve it." } });
  const updated = await prisma.$transaction(async tx => {
    const claimed = await tx.purchaseOrder.updateMany({ where: { id: po.id, status: PurchaseOrderStatus.SUBMITTED }, data: { status: PurchaseOrderStatus.APPROVED, approvedById: req.user!.id, approvedAt: new Date() } });
    if (claimed.count !== 1) throw Object.assign(new Error("This purchase order was already reviewed."), { status: 409, code: "PURCHASE_ORDER_ALREADY_REVIEWED" });
    const value = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    await audit(tx, req.user!.id, "PURCHASE_ORDER_APPROVED", "PurchaseOrder", po.id, { orderNumber: po.orderNumber, subtotal: po.subtotal.toString() });
    if (po.createdById !== req.user!.id) await notify(tx, {
      recipientId: po.createdById, actorId: req.user!.id, projectId: po.projectId, type: NotificationType.PURCHASE_ORDER_APPROVED,
      title: "Purchase order approved", message: "Purchase order " + po.orderNumber + " has been approved.",
      entityType: "PurchaseOrder", entityId: po.id
    });
    return value;
  });
  return res.json({ purchaseOrder: updated, message: "Purchase order approved. Material receipts can now be recorded." });
}));
app.post("/api/purchase-orders/:id/receipts", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const body = z.object({
    receiptNumber: z.string().min(2).max(100),
    receivedAt: z.string().datetime().optional(),
    evidenceUrl: z.string().url().optional(),
    notes: z.string().max(1000).optional(),
    lines: z.array(z.object({ lineId: z.string().uuid(), receivedQty: z.number().positive().max(1_000_000) })).min(1).max(200)
  }).parse(req.body);
  const receivedLineIds = body.lines.map(line => line.lineId);
  if (new Set(receivedLineIds).size !== receivedLineIds.length) return res.status(400).json({ error: { code: "DUPLICATE_RECEIPT_LINE", message: "Each purchase-order line can appear only once in a material receipt." } });
  const poId = routeParam(req, "id");
  const poForAccess = await prisma.purchaseOrder.findUnique({ where: { id: poId }, select: { projectId: true } });
  if (!poForAccess || !(await projectAccess(req.user!, poForAccess.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PURCHASE_ORDER_NOT_FOUND", message: "Purchase order was not found." } });
  const result = await prisma.$transaction(async tx => {
    const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } });
    if (!po || (po.status !== PurchaseOrderStatus.APPROVED && po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED)) throw Object.assign(new Error("Material can only be received against an approved purchase order."), { status: 409, code: "PURCHASE_ORDER_NOT_APPROVED" });
    const lineMap = new Map(po.lines.map(line => [line.id, line]));
    for (const received of body.lines) {
      const line = lineMap.get(received.lineId);
      if (!line || line.receivedQty.plus(received.receivedQty).greaterThan(line.quantity)) throw Object.assign(new Error("Received quantity exceeds the purchase order quantity or references an invalid line."), { status: 400, code: "INVALID_RECEIPT_QUANTITY" });
    }
    for (const received of body.lines) {
      const line = lineMap.get(received.lineId);
      if (!line) throw Object.assign(new Error("Receipt references an invalid purchase-order line."), { status: 400, code: "INVALID_RECEIPT_LINE" });
      const updatedLine = await tx.purchaseOrderLine.updateMany({
        where: { id: received.lineId, receivedQty: { lte: line.quantity.minus(money(received.receivedQty)) } },
        data: { receivedQty: { increment: money(received.receivedQty) } }
      });
      if (updatedLine.count !== 1) throw Object.assign(new Error("Another receipt changed this purchase-order line. Refresh and retry the receipt."), { status: 409, code: "RECEIPT_QUANTITY_CONFLICT" });
    }
    const receipt = await tx.materialReceipt.create({ data: {
      purchaseOrderId: po.id, receiptNumber: body.receiptNumber, receivedAt: body.receivedAt ? new Date(body.receivedAt) : new Date(),
      receivedBy: req.user!.id, evidenceUrl: body.evidenceUrl, notes: body.notes, lines: body.lines
    } });
    const fresh = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, include: { lines: true } });
    const complete = fresh.lines.every(line => line.receivedQty.greaterThanOrEqualTo(line.quantity));
    const updated = await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: complete ? PurchaseOrderStatus.RECEIVED : PurchaseOrderStatus.PARTIALLY_RECEIVED } });
    await audit(tx, req.user!.id, "MATERIAL_RECEIPT_RECORDED", "MaterialReceipt", receipt.id, { purchaseOrderId: po.id, receiptNumber: receipt.receiptNumber, complete });
    return { receipt, purchaseOrder: updated };
  });
  return res.status(201).json({ ...result, message: "Material receipt recorded. Invoice/payment must still be verified and posted separately to the project ledger." });
}));

app.get("/api/projects/:id/labour", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const records = await prisma.labourRecord.findMany({ where: { projectId }, orderBy: { workDate: "desc" } });
  return res.json({ labourRecords: records });
}));
app.post("/api/projects/:id/labour", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const body = z.object({
    workerName: z.string().min(2).max(160),
    workDate: z.string().datetime(),
    workType: z.string().min(2).max(100),
    description: z.string().min(3).max(500),
    quantity: z.number().positive().max(1_000_000),
    unit: z.string().min(1).max(24),
    rate: z.number().nonnegative().max(1_000_000_000),
    evidenceUrl: z.string().url().optional()
  }).parse(req.body);
  const projectId = routeParam(req, "id");
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project || !(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const amount = money(body.quantity).mul(money(body.rate));
  const record = await prisma.$transaction(async tx => {
    const labour = await tx.labourRecord.create({ data: {
      projectId, workerName: body.workerName, workDate: new Date(body.workDate), workType: body.workType,
      description: body.description, quantity: money(body.quantity), unit: body.unit, rate: money(body.rate),
      amount, evidenceUrl: body.evidenceUrl, recordedById: req.user!.id
    } });
    await audit(tx, req.user!.id, "LABOUR_RECORD_SUBMITTED", "LabourRecord", labour.id, { projectId, amount: amount.toFixed(2) });
    return labour;
  });
  return res.status(201).json({ labourRecord: record, message: "Labour record submitted for supervisor and finance review. It has not been charged to the project ledger." });
}));
app.post("/api/labour/:id/approve", authenticate, allow(...financeRoles), asyncRoute(async (req, res) => {
  const recordForAccess = await prisma.labourRecord.findUnique({ where: { id: routeParam(req, "id") } });
  if (!recordForAccess || !(await projectAccess(req.user!, recordForAccess.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "LABOUR_RECORD_NOT_FOUND", message: "Labour record was not found." } });
  const record = await prisma.$transaction(async tx => {
    const current = await tx.labourRecord.findUnique({ where: { id: routeParam(req, "id") } });
    if (!current || current.status !== LabourRecordStatus.SUBMITTED) throw Object.assign(new Error("Only submitted labour records can be approved."), { status: 409, code: "LABOUR_RECORD_NOT_SUBMITTED" });
    if (!isMakerCheckerValid(current.recordedById, req.user!.id)) throw Object.assign(new Error("The person who recorded labour cannot approve the same record."), { status: 403, code: "LABOUR_SELF_APPROVAL_BLOCKED" });
    const claimed = await tx.labourRecord.updateMany({ where: { id: current.id, status: LabourRecordStatus.SUBMITTED }, data: { status: LabourRecordStatus.APPROVED, approvedById: req.user!.id, approvedAt: new Date() } });
    if (claimed.count !== 1) throw Object.assign(new Error("This labour record was already reviewed."), { status: 409, code: "LABOUR_RECORD_ALREADY_REVIEWED" });
    const approved = await tx.labourRecord.findUniqueOrThrow({ where: { id: current.id } });
    await tx.ledgerEntry.create({ data: {
      projectId: current.projectId, type: LedgerType.LABOUR_EXPENSE, status: LedgerStatus.PENDING,
      amount: current.amount, description: "Approved labour: " + current.description,
      vendorOrWorker: current.workerName, quantity: current.quantity, unit: current.unit, unitRate: current.rate,
      evidenceUrl: current.evidenceUrl, idempotencyKey: "labour-record:" + current.id, createdById: req.user!.id
    } });
    await audit(tx, req.user!.id, "LABOUR_RECORD_APPROVED", "LabourRecord", current.id, { projectId: current.projectId, amount: current.amount.toString() });
    if (current.recordedById !== req.user!.id) await notify(tx, {
      recipientId: current.recordedById, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.LABOUR_APPROVED,
      title: "Labour record approved", message: "Your labour record for " + current.workerName + " has been approved and queued for Finance posting.",
      entityType: "LabourRecord", entityId: current.id
    });
    return approved;
  });
  return res.json({ labourRecord: record, message: "Labour approved and queued as a pending ledger expense. Finance must separately approve and post the expense." });
}));

const inspectionCreateSchema = z.object({
  category: z.nativeEnum(ProjectInspectionCategory).default(ProjectInspectionCategory.QUALITY),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(1500).optional(),
  scheduledAt: z.string().datetime().optional(),
  customerVisible: z.boolean().default(false),
  checks: z.array(z.object({
    title: z.string().trim().min(3).max(240),
    isRequired: z.boolean().default(true)
  })).min(1).max(60)
});
app.get("/api/projects/:id/inspections", authenticate, asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "VIEW"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const customerView = req.user!.role === UserRole.CUSTOMER || req.user!.role === UserRole.BRANCH_PARTNER;
  const inspections = await prisma.projectInspection.findMany({
    where: { projectId, ...(customerView ? { customerVisible: true } : {}) },
    orderBy: [{ scheduledAt: "asc" }, { createdAt: "desc" }],
    include: { checks: { orderBy: { sequence: "asc" } }, createdBy: { select: { id: true, name: true } }, inspectedBy: { select: { id: true, name: true } } }
  });
  return res.json({ inspections });
}));
app.post("/api/projects/:id/inspections", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = inspectionCreateSchema.parse(req.body);
  if (!body.checks.some(check => check.isRequired)) return res.status(400).json({ error: { code: "INSPECTION_REQUIRED_CHECK_MISSING", message: "Add at least one required checklist item." } });
  if (body.customerVisible && !(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(403).json({ error: { code: "INSPECTION_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can publish inspections to the customer portal." } });
  const inspection = await prisma.$transaction(async tx => {
    const created = await tx.projectInspection.create({ data: {
      projectId, category: body.category, title: body.title, description: body.description,
      scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : undefined,
      customerVisible: body.customerVisible, createdById: req.user!.id,
      status: body.scheduledAt ? ProjectInspectionStatus.SCHEDULED : ProjectInspectionStatus.DRAFT,
      checks: { create: body.checks.map((check, sequence) => ({ title: check.title, isRequired: check.isRequired, sequence })) }
    }, include: { checks: { orderBy: { sequence: "asc" } } } });
    await audit(tx, req.user!.id, "PROJECT_INSPECTION_CREATED", "ProjectInspection", created.id, { projectId, category: body.category, checkCount: body.checks.length });
    return created;
  });
  return res.status(201).json({ inspection, message: "Inspection checklist created." });
}));
app.patch("/api/inspections/:id", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.projectInspection.findUnique({ where: { id }, include: { checks: true } });
  if (!current || !(await projectAccess(req.user!, current.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "INSPECTION_NOT_FOUND", message: "Inspection was not found." } });
  const body = z.object({
    status: z.nativeEnum(ProjectInspectionStatus).optional(),
    resultSummary: z.string().trim().max(1500).nullable().optional(),
    correctiveAction: z.string().trim().max(1500).nullable().optional(),
    customerVisible: z.boolean().optional(),
    checks: z.array(z.object({
      id: z.string().uuid(),
      result: z.nativeEnum(InspectionCheckResult),
      notes: z.string().trim().max(800).nullable().optional()
    })).max(60).optional()
  }).parse(req.body);
  if (body.customerVisible !== undefined && !(await projectAccess(req.user!, current.projectId, "MANAGE"))) return res.status(403).json({ error: { code: "INSPECTION_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can change inspection visibility." } });
  const allowed: Record<ProjectInspectionStatus, ProjectInspectionStatus[]> = {
    DRAFT: [ProjectInspectionStatus.SCHEDULED, ProjectInspectionStatus.CANCELLED],
    SCHEDULED: [ProjectInspectionStatus.IN_PROGRESS, ProjectInspectionStatus.CANCELLED],
    IN_PROGRESS: [ProjectInspectionStatus.PASSED, ProjectInspectionStatus.FAILED, ProjectInspectionStatus.CANCELLED],
    FAILED: [ProjectInspectionStatus.SCHEDULED, ProjectInspectionStatus.IN_PROGRESS, ProjectInspectionStatus.CANCELLED],
    PASSED: [],
    CANCELLED: []
  };
  if (body.status && body.status !== current.status && !allowed[current.status].includes(body.status)) return res.status(409).json({ error: { code: "INVALID_INSPECTION_TRANSITION", message: "This inspection cannot move from " + current.status + " to " + body.status + "." } });
  if (body.checks && ["PASSED", "CANCELLED"].includes(current.status)) return res.status(409).json({ error: { code: "INSPECTION_LOCKED", message: "A passed or cancelled inspection cannot be edited." } });
  if (body.checks) {
    const known = new Set(current.checks.map(check => check.id));
    if (body.checks.some(check => !known.has(check.id)) || new Set(body.checks.map(check => check.id)).size !== body.checks.length) return res.status(400).json({ error: { code: "INVALID_INSPECTION_CHECK", message: "Each checklist result must refer to a unique check in this inspection." } });
  }
  const resultingChecks = current.checks.map(check => {
    const update = body.checks?.find(value => value.id === check.id);
    return { ...check, result: update?.result ?? check.result };
  });
  const finalStatus = body.status || current.status;
  const finalSummary = body.resultSummary === undefined ? current.resultSummary : body.resultSummary;
  const finalCorrectiveAction = body.correctiveAction === undefined ? current.correctiveAction : body.correctiveAction;
  if ((finalStatus === ProjectInspectionStatus.PASSED || finalStatus === ProjectInspectionStatus.FAILED) && !finalSummary?.trim()) return res.status(400).json({ error: { code: "INSPECTION_RESULT_SUMMARY_REQUIRED", message: "Add an inspection result summary before closing the inspection." } });
  if (finalStatus === ProjectInspectionStatus.FAILED && !finalCorrectiveAction?.trim()) return res.status(400).json({ error: { code: "INSPECTION_CORRECTIVE_ACTION_REQUIRED", message: "A corrective action is required for a failed inspection." } });
  if (finalStatus === ProjectInspectionStatus.PASSED || finalStatus === ProjectInspectionStatus.FAILED) {
    const required = resultingChecks.filter(check => check.isRequired);
    if (required.some(check => check.result === InspectionCheckResult.PENDING)) return res.status(409).json({ error: { code: "INSPECTION_CHECKS_INCOMPLETE", message: "Complete every required checklist item before recording an inspection result." } });
    if (finalStatus === ProjectInspectionStatus.PASSED && required.some(check => check.result === InspectionCheckResult.FAIL)) return res.status(409).json({ error: { code: "INSPECTION_HAS_FAILED_CHECKS", message: "A failed required check prevents the inspection from passing." } });
    if (finalStatus === ProjectInspectionStatus.FAILED && !required.some(check => check.result === InspectionCheckResult.FAIL)) return res.status(409).json({ error: { code: "INSPECTION_FAILURE_REQUIRED", message: "Mark at least one required checklist item as failed before recording a failed inspection." } });
  }
  const updated = await prisma.$transaction(async tx => {
    for (const check of body.checks || []) await tx.inspectionCheck.update({ where: { id: check.id }, data: { result: check.result, notes: check.notes } });
    const saved = await tx.projectInspection.update({ where: { id }, data: {
      status: body.status,
      resultSummary: body.resultSummary,
      correctiveAction: body.correctiveAction,
      customerVisible: body.customerVisible,
      inspectedAt: finalStatus === ProjectInspectionStatus.PASSED || finalStatus === ProjectInspectionStatus.FAILED ? new Date() : undefined,
      inspectedById: finalStatus === ProjectInspectionStatus.PASSED || finalStatus === ProjectInspectionStatus.FAILED ? req.user!.id : undefined
    }, include: { checks: { orderBy: { sequence: "asc" } }, createdBy: { select: { id: true, name: true } }, inspectedBy: { select: { id: true, name: true } } } });
    await audit(tx, req.user!.id, "PROJECT_INSPECTION_UPDATED", "ProjectInspection", id, { projectId: current.projectId, status: finalStatus, updatedChecks: body.checks?.length || 0, customerVisible: body.customerVisible });
    return saved;
  });
  return res.json({ inspection: updated, message: "Inspection updated successfully." });
}));

const projectMemberSchema = z.object({
  userId: z.string().uuid(),
  access: z.enum(["VIEW", "UPDATE", "MANAGE"]).default("UPDATE")
});
app.post("/api/projects/:id/members", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = projectMemberSchema.parse(req.body);
  const memberUser = await prisma.user.findFirst({ where: { id: body.userId, active: true, role: { not: UserRole.CUSTOMER } }, select: { id: true, name: true, role: true } });
  if (!memberUser) return res.status(404).json({ error: { code: "STAFF_USER_NOT_FOUND", message: "Select an active staff account." } });
  const previous = await prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: memberUser.id } } });
  const membership = await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId, userId: memberUser.id } },
    create: { projectId, userId: memberUser.id, access: body.access },
    update: { access: body.access }
  });
  await prisma.$transaction(async tx => {
    await audit(tx, req.user!.id, "PROJECT_MEMBER_ASSIGNED", "ProjectMember", membership.id, { projectId, userId: memberUser.id, access: body.access });
    if (memberUser.id !== req.user!.id && (!previous || previous.access !== body.access)) await notify(tx, {
      recipientId: memberUser.id, actorId: req.user!.id, projectId, type: NotificationType.GENERAL,
      title: "Added to a Sanora project", message: "You have been assigned to a project with " + body.access.toLowerCase() + " access.",
      entityType: "ProjectMember", entityId: membership.id
    });
  });
  return res.status(201).json({ membership, user: memberUser, message: previous ? "Project access updated." : "Staff member added to project." });
}));

const projectUpdateSchema = z.object({
  category: z.nativeEnum(ProjectUpdateCategory).default(ProjectUpdateCategory.GENERAL),
  title: z.string().min(3).max(160),
  description: z.string().min(3).max(2000),
  recordedAt: z.string().datetime().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  customerVisible: z.boolean().default(false)
}).superRefine((value, ctx) => {
  if ((value.latitude === undefined) !== (value.longitude === undefined)) {
    ctx.addIssue({ code: "custom", message: "Latitude and longitude must be supplied together.", path: ["latitude"] });
  }
});
app.get("/api/projects/:id/updates", authenticate, asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const customerView = req.user!.role === UserRole.CUSTOMER || req.user!.role === UserRole.BRANCH_PARTNER;
  const updates = await prisma.projectUpdate.findMany({
    where: { projectId, ...(customerView ? { customerVisible: true } : {}) }, orderBy: { recordedAt: "desc" }, take: 100,
    include: {
      createdBy: { select: { id: true, name: true, role: true } },
      documents: { where: { status: ProjectDocumentStatus.AVAILABLE, ...(customerView ? { customerVisible: true } : {}) }, select: { id: true, originalName: true, contentType: true, sizeBytes: true, customerVisible: true } }
    }
  });
  return res.json({ updates });
}));
app.post("/api/projects/:id/updates", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.SITE_ENGINEER), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = projectUpdateSchema.parse(req.body);
  if (body.customerVisible && !(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(403).json({ error: { code: "UPDATE_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can publish site updates to the customer portal." } });
  const update = await prisma.$transaction(async tx => {
    const created = await tx.projectUpdate.create({
      data: {
        projectId, category: body.category, title: body.title, description: body.description,
        recordedAt: body.recordedAt ? new Date(body.recordedAt) : new Date(),
        latitude: body.latitude === undefined ? undefined : money(body.latitude),
        longitude: body.longitude === undefined ? undefined : money(body.longitude),
        createdById: req.user!.id, customerVisible: body.customerVisible
      },
      include: { createdBy: { select: { id: true, name: true, role: true } } }
    });
    await audit(tx, req.user!.id, "PROJECT_UPDATE_RECORDED", "ProjectUpdate", created.id, {
      projectId, category: body.category, hasLocation: body.latitude !== undefined
    });
    if (body.customerVisible) {
      const project = await tx.project.findUnique({ where: { id: projectId }, select: { customerId: true } });
      if (project?.customerId && project.customerId !== req.user!.id) await notify(tx, {
        recipientId: project.customerId, actorId: req.user!.id, projectId, type: NotificationType.SITE_UPDATE_PUBLISHED,
        title: "New site update published", message: "A new site update is available in your Sanora project workspace.",
        entityType: "ProjectUpdate", entityId: created.id
      });
    }
    return created;
  });
  return res.status(201).json({ update, message: "Site update recorded successfully." });
}));


app.post("/api/project-updates/:id/customer-visibility", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER), asyncRoute(async (req, res) => {
  const update = await prisma.projectUpdate.findUnique({ where: { id: routeParam(req, "id") } });
  if (!update || !(await projectAccess(req.user!, update.projectId, "MANAGE"))) return res.status(404).json({ error: { code: "PROJECT_UPDATE_NOT_FOUND", message: "Site update was not found." } });
  const body = z.object({ customerVisible: z.boolean() }).parse(req.body);
  const saved = await prisma.$transaction(async tx => {
    const result = await tx.projectUpdate.update({ where: { id: update.id }, data: { customerVisible: body.customerVisible } });
    const photos = await tx.projectDocument.updateMany({
      where: { projectUpdateId: result.id, category: ProjectDocumentCategory.SITE_PHOTO },
      data: { customerVisible: body.customerVisible }
    });
    await audit(tx, req.user!.id, "PROJECT_UPDATE_VISIBILITY_CHANGED", "ProjectUpdate", result.id, { projectId: result.projectId, customerVisible: body.customerVisible, linkedPhotosUpdated: photos.count });
    if (body.customerVisible && !update.customerVisible) {
      const project = await tx.project.findUnique({ where: { id: result.projectId }, select: { customerId: true } });
      if (project?.customerId && project.customerId !== req.user!.id) await notify(tx, {
        recipientId: project.customerId, actorId: req.user!.id, projectId: result.projectId, type: NotificationType.SITE_UPDATE_PUBLISHED,
        title: "New site update published", message: "A site update is now available in your Sanora project workspace.",
        entityType: "ProjectUpdate", entityId: result.id
      });
    }
    return result;
  });
  return res.json({ update: { id: saved.id, customerVisible: saved.customerVisible }, message: body.customerVisible ? "Site update published to the customer portal." : "Site update is now internal only." });
}));




const receptionRoles: UserRole[] = [UserRole.FRONT_DESK, UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS];
const receptionCategoryCopy: Record<string, { subject: string; heading: string; body: string }> = {
  PROPERTY_BUY: { subject: "Explore properties with Sanora Spaces", heading: "Looking to buy a property?", body: "Thank you for your interest in Sanora Spaces. We can help you explore available plots and properties, understand the location and documentation, and arrange a discussion or site visit. Reply to this message with your preferred location, budget range and requirements so our team can assist you." },
  PROPERTY_SELL: { subject: "Property selling assistance | Sanora Spaces", heading: "Planning to sell your property?", body: "Thank you for contacting Sanora Spaces. Our team can understand your property details and connect with you regarding the selling process. Please share the property location, type, approximate area and your preferred contact time so we can take this forward." },
  CONSTRUCTION: { subject: "Construction solutions | Sanora Spaces", heading: "Planning a construction project?", body: "Thank you for considering Sanora Spaces. We support PEB structures, factory sheds, warehouses, farm villas and related construction requirements. Share your project location, approximate dimensions, intended use and timeline so our team can arrange an initial discussion. Estimates are indicative and final material and labour costs are based on actual project requirements." },
  GENERAL_INTRO: { subject: "Welcome to Sanora Spaces", heading: "Smart Spaces, Better Life.", body: "Thank you for your interest in Sanora Spaces. We work across property, PEB and industrial structures, farm villas and construction support. Our team would be happy to understand what you are looking for and guide you to the right service. Reply with your requirement and preferred contact time." }
};
const receptionMessageSchema = z.object({
  category: z.enum(["PROPERTY_BUY", "PROPERTY_SELL", "CONSTRUCTION", "GENERAL_INTRO"]),
  channel: z.enum(["EMAIL", "WHATSAPP"]),
  recipient: z.string().trim().min(3).max(254),
  recipientName: z.string().trim().max(120).optional().default(""),
  consentConfirmed: z.literal(true)
});
app.get("/api/reception/messages", authenticate, asyncRoute(async (req, res) => {
  if (!receptionRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "RECEPTION_ACCESS_RESTRICTED", message: "Reception communications are available only to authorised office staff." } });
  const messages = await prisma.communicationLog.findMany({
    orderBy: { createdAt: "desc" }, take: 100,
    include: { actor: { select: { name: true } } }
  });
  return res.json({ messages });
}));
app.post("/api/reception/messages", authenticate, asyncRoute(async (req, res) => {
  if (!receptionRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "RECEPTION_ACCESS_RESTRICTED", message: "Reception communications are available only to authorised office staff." } });
  const body = receptionMessageSchema.parse(req.body);
  const copy = receptionCategoryCopy[body.category]!;
  const greeting = body.recipientName ? "Hello " + body.recipientName + ",\n\n" : "Hello,\n\n";
  const messageText = greeting + copy.body + "\n\nRegards,\nSanora Spaces\nSmart Spaces, Better Life.\n+91 82960 22107 | info@sanoraspaces.com | sanoraspaces.com";
  const email = body.channel === "EMAIL";
  if (email && !z.string().email().safeParse(body.recipient).success) return res.status(400).json({ error: { code: "INVALID_EMAIL", message: "Enter a valid email address." } });
  if (!email && !/^\+?[1-9]\d{7,14}$/.test(body.recipient.replace(/[\s()-]/g, ""))) return res.status(400).json({ error: { code: "INVALID_WHATSAPP_NUMBER", message: "Enter the WhatsApp number with country code, e.g. +919876543210." } });
  const log = await prisma.communicationLog.create({ data: {
    actorId: req.user!.id, category: body.category, channel: body.channel, recipient: body.recipient,
    subject: email ? copy.subject : null, message: messageText, consentConfirmed: true, status: "FAILED"
  } });
  try {
    let providerMessageId: string | undefined;
    if (email) {
      const apiKey = process.env.RESEND_API_KEY;
      const from = process.env.RESEND_FROM_EMAIL;
      if (!apiKey || !from) throw new Error("Email delivery is not configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL.");
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [body.recipient], subject: copy.subject, text: messageText, html: "<div style='font-family:Arial,sans-serif;line-height:1.7;white-space:pre-line'>" + messageText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + "</div>" })
      });
      const payload = await response.json().catch(() => ({})) as { id?: string; message?: string };
      if (!response.ok) throw new Error(payload.message || "Email provider rejected the message.");
      providerMessageId = payload.id;
    } else {
      const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
      const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
      if (!phoneId || !accessToken) throw new Error("WhatsApp delivery is not configured. Set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN.");
      const templateName = process.env.WHATSAPP_TEMPLATE_NAME || "sanora_reception_message";
      const languageCode = process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en";
      const response = await fetch("https://graph.facebook.com/v21.0/" + encodeURIComponent(phoneId) + "/messages", {
        method: "POST", headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp", recipient_type: "individual",
          to: body.recipient.replace(/[\s()+-]/g, ""),
          type: "template",
          template: { name: templateName, language: { code: languageCode }, components: [{ type: "body", parameters: [{ type: "text", text: (body.recipientName ? "Hello " + body.recipientName + ". " : "") + copy.body + " Contact: +91 82960 22107 | info@sanoraspaces.com | sanoraspaces.com" }] }] }
        })
      });
      const payload = await response.json().catch(() => ({})) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message || "WhatsApp provider rejected the message. Check the approved template and recipient.");
      providerMessageId = payload.messages?.[0]?.id;
    }
    await prisma.communicationLog.update({ where: { id: log.id }, data: { status: "SENT", providerMessageId } });
    await prisma.$transaction(tx => audit(tx, req.user!.id, "RECEPTION_MESSAGE_SENT", "CommunicationLog", log.id, { category: body.category, channel: body.channel, recipient: body.recipient }));
    return res.status(201).json({ id: log.id, status: "SENT", message: (email ? "Email" : "WhatsApp message") + " accepted by the provider." });
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 500) : "Message delivery failed.";
    await prisma.communicationLog.update({ where: { id: log.id }, data: { status: "FAILED", errorMessage: reason } });
    await prisma.$transaction(tx => audit(tx, req.user!.id, "RECEPTION_MESSAGE_FAILED", "CommunicationLog", log.id, { category: body.category, channel: body.channel, recipient: body.recipient, reason }));
    return res.status(502).json({ error: { code: "MESSAGE_DELIVERY_FAILED", message: reason }, communicationId: log.id });
  }
}));

const leadRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.SALES];
const leadGlobalRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS];
app.get("/api/leads", authenticate, asyncRoute(async (req, res) => {
  if (!leadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "LEAD_ACCESS_RESTRICTED", message: "Lead management is available to authorised sales and management users." } });
  let where: Prisma.LeadWhereInput;
  if (leadGlobalRoles.includes(req.user!.role)) where = {};
  else if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const branchIds = await userBranchIds(req.user!);
    where = { branchId: { in: branchIds } };
  } else where = { OR: [{ assignedToId: req.user!.id }, { assignedToId: null }] };
  const leads = await prisma.lead.findMany({
    where, orderBy: { createdAt: "desc" }, take: 100,
    include: { assignedTo: { select: { id: true, name: true, role: true } } }
  });
  return res.json({ leads });
}));
app.patch("/api/leads/:id", authenticate, allow(...leadRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.lead.findUnique({ where: { id } });
  if (!current) return res.status(404).json({ error: { code: "LEAD_NOT_FOUND", message: "Enquiry was not found." } });
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "LEAD_READ_ONLY", message: "Branch partners have read-only access to branch enquiries." } });
  if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const branchIds = await userBranchIds(req.user!);
    if (!current.branchId || !branchIds.includes(current.branchId)) return res.status(404).json({ error: { code: "LEAD_NOT_FOUND", message: "Enquiry was not found." } });
  } else if (!leadGlobalRoles.includes(req.user!.role) && current.assignedToId && current.assignedToId !== req.user!.id) return res.status(404).json({ error: { code: "LEAD_NOT_FOUND", message: "Enquiry was not found." } });
  const body = z.object({
    status: z.nativeEnum(LeadStatus).optional(),
    assignedToId: z.string().uuid().nullable().optional(),
    internalNotes: z.string().trim().max(2000).nullable().optional()
  }).parse(req.body);
  if (body.assignedToId && !leadGlobalRoles.includes(req.user!.role) && body.assignedToId !== req.user!.id) return res.status(403).json({ error: { code: "LEAD_ASSIGNMENT_RESTRICTED", message: "Sales users can assign enquiries only to themselves." } });
  if (body.assignedToId) {
    const assignee = await prisma.user.findFirst({ where: { id: body.assignedToId, active: true, role: { in: leadRoles } }, select: { id: true } });
    if (!assignee) return res.status(400).json({ error: { code: "INVALID_LEAD_ASSIGNEE", message: "Select an active sales or management user." } });
  }
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.lead.update({ where: { id }, data: body, include: { assignedTo: { select: { id: true, name: true, role: true } } } });
    if (body.assignedToId && body.assignedToId !== current.assignedToId && body.assignedToId !== req.user!.id) await notify(tx, {
      recipientId: body.assignedToId, actorId: req.user!.id, type: NotificationType.GENERAL,
      title: "Website enquiry assigned", message: "A new enquiry from " + saved.name + " has been assigned to you.",
      entityType: "Lead", entityId: saved.id
    });
    await audit(tx, req.user!.id, "LEAD_UPDATED", "Lead", id, { changes: Object.keys(body), status: saved.status, assignedToId: saved.assignedToId });
    return saved;
  });
  return res.json({ lead: updated, message: "Enquiry updated." });
}));

app.get("/api/notifications", authenticate, asyncRoute(async (req, res) => {
  const [notifications, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { recipientId: req.user!.id }, orderBy: { createdAt: "desc" }, take: 50,
      include: { project: { select: { id: true, code: true, name: true } } }
    }),
    prisma.notification.count({ where: { recipientId: req.user!.id, readAt: null } })
  ]);
  return res.json({ notifications, unreadCount });
}));
app.post("/api/notifications/:id/read", authenticate, asyncRoute(async (req, res) => {
  const result = await prisma.notification.updateMany({
    where: { id: routeParam(req, "id"), recipientId: req.user!.id, readAt: null },
    data: { readAt: new Date() }
  });
  if (!result.count) return res.status(404).json({ error: { code: "NOTIFICATION_NOT_FOUND", message: "Notification was not found or is already read." } });
  return res.json({ message: "Notification marked as read." });
}));
app.post("/api/notifications/read-all", authenticate, asyncRoute(async (req, res) => {
  const result = await prisma.notification.updateMany({ where: { recipientId: req.user!.id, readAt: null }, data: { readAt: new Date() } });
  return res.json({ updated: result.count, message: "All notifications marked as read." });
}));

app.get("/api/operations/summary", authenticate, asyncRoute(async (req, res) => {
  const dashboardRoles = [...staffRoles, UserRole.AUDITOR];
  if (!dashboardRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "OPERATIONS_DASHBOARD_RESTRICTED", message: "The operations overview is available to authorised staff accounts." } });
  const projectWhere: Prisma.ProjectWhereInput = projectWideViewRoles.includes(req.user!.role)
    ? {}
    : { OR: [{ createdById: req.user!.id }, { members: { some: { userId: req.user!.id } } }] };
  const projects = await prisma.project.findMany({
    where: projectWhere, orderBy: { updatedAt: "desc" },
    select: { id: true, code: true, name: true, status: true, location: true, updatedAt: true }
  });
  const projectIds = projects.map(project => project.id);
  const leadWhere: Prisma.LeadWhereInput = leadGlobalRoles.includes(req.user!.role) ? {} : { OR: [{ assignedToId: req.user!.id }, { assignedToId: null }] };
  const newLeads = leadRoles.includes(req.user!.role) ? await prisma.lead.count({ where: { ...leadWhere, status: LeadStatus.NEW } }) : 0;
  if (!projectIds.length) return res.json({
    summary: { totalProjects: 0, activeProjects: 0, pendingTopUps: 0, pendingExpenseReviews: 0, purchaseOrdersAwaitingApproval: 0, labourRecordsAwaitingApproval: 0, blockedTasks: 0, overdueTasks: 0, newLeads },
    recentProjects: []
  });
  const now = new Date();
  const [pendingTopUps, pendingExpenseReviews, purchaseOrdersAwaitingApproval, labourRecordsAwaitingApproval, blockedTasks, overdueTasks] = await Promise.all([
    prisma.topUpRequest.count({ where: { projectId: { in: projectIds }, status: TopUpRequestStatus.SUBMITTED } }),
    prisma.ledgerEntry.count({ where: { projectId: { in: projectIds }, status: { in: [LedgerStatus.PENDING, LedgerStatus.APPROVED] }, type: { in: [LedgerType.MATERIAL_EXPENSE, LedgerType.LABOUR_EXPENSE, LedgerType.OTHER_EXPENSE, LedgerType.REFUND] } } }),
    prisma.purchaseOrder.count({ where: { projectId: { in: projectIds }, status: PurchaseOrderStatus.SUBMITTED } }),
    prisma.labourRecord.count({ where: { projectId: { in: projectIds }, status: LabourRecordStatus.SUBMITTED } }),
    prisma.projectTask.count({ where: { projectId: { in: projectIds }, status: ProjectTaskStatus.BLOCKED } }),
    prisma.projectTask.count({ where: { projectId: { in: projectIds }, dueDate: { lt: now }, status: { in: [ProjectTaskStatus.TODO, ProjectTaskStatus.IN_PROGRESS, ProjectTaskStatus.BLOCKED, ProjectTaskStatus.IN_REVIEW] } } })
  ]);
  const activeProjects = projects.filter(project => project.status !== ProjectStatus.COMPLETED && project.status !== ProjectStatus.CANCELLED).length;
  return res.json({
    summary: {
      totalProjects: projects.length, activeProjects, pendingTopUps, pendingExpenseReviews,
      purchaseOrdersAwaitingApproval, labourRecordsAwaitingApproval, blockedTasks, overdueTasks, newLeads
    },
    recentProjects: projects.slice(0, 6)
  });
}));


app.get("/api/projects/:id/finance-queue", authenticate, asyncRoute(async (req, res) => {
  if (!financeRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "FINANCE_ROLE_REQUIRED", message: "Finance review queues are available only to authorised Finance users." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const [ledgerEntries, labourRecords, purchaseOrders] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { projectId, status: { in: [LedgerStatus.PENDING, LedgerStatus.APPROVED] }, type: { in: [LedgerType.MATERIAL_EXPENSE, LedgerType.LABOUR_EXPENSE, LedgerType.OTHER_EXPENSE, LedgerType.REFUND] } },
      include: { createdBy: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" }, take: 100
    }),
    prisma.labourRecord.findMany({
      where: { projectId, status: LabourRecordStatus.SUBMITTED },
      include: { recordedBy: { select: { id: true, name: true } } }, orderBy: { workDate: "asc" }, take: 100
    }),
    prisma.purchaseOrder.findMany({
      where: { projectId, status: PurchaseOrderStatus.SUBMITTED },
      include: { vendor: { select: { id: true, name: true } }, lines: true, createdBy: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" }, take: 100
    })
  ]);
  return res.json({ ledgerEntries, labourRecords, purchaseOrders });
}));

app.get("/api/projects/:id/documents", authenticate, asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const customer = req.user!.role === UserRole.CUSTOMER || req.user!.role === UserRole.BRANCH_PARTNER;
  const documents = await prisma.projectDocument.findMany({
    where: { projectId, status: ProjectDocumentStatus.AVAILABLE, ...(customer ? { customerVisible: true, OR: [{ projectUpdateId: null }, { projectUpdate: { is: { customerVisible: true } } }] } : {}) },
    select: { id: true, category: true, originalName: true, contentType: true, sizeBytes: true, description: true, customerVisible: true, createdAt: true, availableAt: true, uploadedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" }, take: 100
  });
  return res.json({ documents });
}));

app.post("/api/projects/:id/documents/upload-url", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = documentUploadSchema.parse(req.body);
  if (body.customerVisible && !(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(403).json({ error: { code: "DOCUMENT_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can publish documents to the customer portal." } });
  if (body.projectUpdateId) {
    const update = await prisma.projectUpdate.findFirst({ where: { id: body.projectUpdateId, projectId }, select: { id: true } });
    if (!update || body.category !== ProjectDocumentCategory.SITE_PHOTO) return res.status(400).json({ error: { code: "INVALID_SITE_PHOTO_LINK", message: "Site photos must be attached to a site update in the same project." } });
  } else if (body.category === ProjectDocumentCategory.SITE_PHOTO) {
    return res.status(400).json({ error: { code: "SITE_PHOTO_UPDATE_REQUIRED", message: "Create a site diary update before uploading its photos." } });
  }
  if (!allowedDocumentTypes.has(body.contentType)) return res.status(415).json({ error: { code: "DOCUMENT_TYPE_NOT_ALLOWED", message: "This file type is not supported. Upload PDF, JPG, PNG, WebP, DOC, DOCX or XLSX files." } });
  const { client, bucket } = getPrivateObjectStore();
  const documentId = randomUUID();
  const storageKey = "projects/" + projectId + "/documents/" + documentId;
  const document = await prisma.projectDocument.create({
    data: { id: documentId, projectId, projectUpdateId: body.projectUpdateId, uploadedById: req.user!.id, category: body.category, originalName: safeFileName(body.fileName), storageKey, contentType: body.contentType, sizeBytes: body.sizeBytes, description: body.description, customerVisible: body.customerVisible }
  });
  try {
    const command = new PutObjectCommand({
      Bucket: bucket, Key: storageKey, ContentType: body.contentType,
      Metadata: { "sanora-document-id": documentId, "sanora-project-id": projectId, "sanora-uploader-id": req.user!.id }
    });
    const uploadUrl = await getSignedUrl(client, command, { expiresIn: 300 });
    await prisma.auditLog.create({ data: { actorId: req.user!.id, action: "PROJECT_DOCUMENT_UPLOAD_REQUESTED", entityType: "ProjectDocument", entityId: documentId, metadata: { projectId, category: body.category, sizeBytes: body.sizeBytes } } });
    return res.status(201).json({ document: { id: document.id, fileName: document.originalName, contentType: document.contentType, sizeBytes: document.sizeBytes }, uploadUrl, method: "PUT", requiredHeaders: { "Content-Type": body.contentType, "x-amz-meta-sanora-document-id": documentId, "x-amz-meta-sanora-project-id": projectId, "x-amz-meta-sanora-uploader-id": req.user!.id }, expiresInSeconds: 300, message: "Upload URL created. Upload the file, then confirm completion." });
  } catch (error) {
    await prisma.projectDocument.delete({ where: { id: documentId } }).catch(() => undefined);
    throw error;
  }
}));

app.post("/api/documents/:id/complete", authenticate, allow(...staffRoles), asyncRoute(async (req, res) => {
  const document = await prisma.projectDocument.findUnique({ where: { id: routeParam(req, "id") } });
  if (!document || document.status !== ProjectDocumentStatus.PENDING_UPLOAD || document.uploadedById !== req.user!.id) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Pending document upload was not found." } });
  if (!(await projectAccess(req.user!, document.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Pending document upload was not found." } });
  const { client, bucket } = getPrivateObjectStore();
  const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: document.storageKey }));
  if (Number(head.ContentLength || 0) !== document.sizeBytes || head.ContentType !== document.contentType || head.Metadata?.["sanora-document-id"] !== document.id || head.Metadata?.["sanora-uploader-id"] !== req.user!.id) {
    return res.status(422).json({ error: { code: "DOCUMENT_UPLOAD_MISMATCH", message: "Uploaded file details do not match the authorised upload. Please retry the upload." } });
  }
  // Fail closed: do not mark the object AVAILABLE unless signature inspection and ClamAV both succeed.
  const scanObject = await client.send(new GetObjectCommand({ Bucket: bucket, Key: document.storageKey }));
  if (!scanObject.Body) throw Object.assign(new Error("Uploaded document could not be read for malware scanning."), { status: 503, code: "MALWARE_SCAN_READ_FAILED" });
  try {
    await scanDocumentWithClamAV(scanObject.Body as AsyncIterable<Uint8Array>, document.contentType, { maxBytes: document.sizeBytes });
  } catch (error) {
    const scanError = error as { code?: string };
    if (scanError.code === "MALWARE_DETECTED") {
      await prisma.$transaction(async tx => {
        await tx.projectDocument.updateMany({ where: { id: document.id, status: ProjectDocumentStatus.PENDING_UPLOAD }, data: { status: ProjectDocumentStatus.REJECTED } });
        await audit(tx, req.user!.id, "PROJECT_DOCUMENT_MALWARE_REJECTED", "ProjectDocument", document.id, { projectId: document.projectId, category: document.category });
      });
    }
    throw error;
  }
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.projectDocument.update({ where: { id: document.id, status: ProjectDocumentStatus.PENDING_UPLOAD }, data: { status: ProjectDocumentStatus.AVAILABLE, availableAt: new Date() } });
    await audit(tx, req.user!.id, "PROJECT_DOCUMENT_UPLOADED", "ProjectDocument", saved.id, { projectId: saved.projectId, category: saved.category, sizeBytes: saved.sizeBytes });
    return saved;
  });
  return res.json({ document: { id: updated.id, fileName: updated.originalName, status: updated.status, availableAt: updated.availableAt }, message: "Document uploaded and verified." });
}));

app.post("/api/documents/:id/download-url", authenticate, asyncRoute(async (req, res) => {
  const body = z.object({ inline: z.boolean().optional() }).parse(req.body || {});
  const document = await prisma.projectDocument.findUnique({ where: { id: routeParam(req, "id") }, include: { projectUpdate: { select: { customerVisible: true } } } });
  if (!document || document.status !== ProjectDocumentStatus.AVAILABLE) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Document was not found." } });
  if (!(await projectAccess(req.user!, document.projectId))) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Document was not found." } });
  if ((req.user!.role === UserRole.CUSTOMER || req.user!.role === UserRole.BRANCH_PARTNER) && (!document.customerVisible || (document.projectUpdateId && !document.projectUpdate?.customerVisible))) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Document was not found." } });
  const { client, bucket } = getPrivateObjectStore();
  const downloadUrl = await getSignedUrl(client, new GetObjectCommand({
    Bucket: bucket, Key: document.storageKey,
    ResponseContentDisposition: (body.inline && document.contentType.startsWith("image/") ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(document.originalName)
  }), { expiresIn: 180 });
  await prisma.auditLog.create({ data: { actorId: req.user!.id, action: "PROJECT_DOCUMENT_DOWNLOAD_LINK_CREATED", entityType: "ProjectDocument", entityId: document.id, metadata: { projectId: document.projectId } } });
  return res.json({ downloadUrl, expiresInSeconds: 180 });
}));

app.post("/api/documents/:id/customer-visibility", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER), asyncRoute(async (req, res) => {
  const document = await prisma.projectDocument.findUnique({ where: { id: routeParam(req, "id") } });
  if (!document || document.status !== ProjectDocumentStatus.AVAILABLE || !(await projectAccess(req.user!, document.projectId, "MANAGE"))) return res.status(404).json({ error: { code: "DOCUMENT_NOT_FOUND", message: "Document was not found." } });
  const body = z.object({ customerVisible: z.boolean() }).parse(req.body);
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.projectDocument.update({ where: { id: document.id }, data: { customerVisible: body.customerVisible } });
    await audit(tx, req.user!.id, "PROJECT_DOCUMENT_VISIBILITY_CHANGED", "ProjectDocument", saved.id, { projectId: saved.projectId, customerVisible: body.customerVisible });
    return saved;
  });
  return res.json({ document: { id: updated.id, customerVisible: updated.customerVisible }, message: body.customerVisible ? "Document is now available to the customer." : "Document is now internal only." });
}));


const planningRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.SITE_ENGINEER];
const projectMemberReadRoles: UserRole[] = [...planningRoles];
const milestoneCreateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(1200).optional(),
  targetDate: z.string().datetime().optional(),
  forecastDate: z.string().datetime().optional(),
  sequence: z.number().int().min(0).max(10000).optional(),
  customerVisible: z.boolean().default(false)
}).superRefine((value, ctx) => {
  if (value.targetDate && value.forecastDate && new Date(value.forecastDate) < new Date(value.targetDate)) ctx.addIssue({ code: "custom", message: "Forecast date cannot be earlier than the target date.", path: ["forecastDate"] });
});
const taskCreateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(2000).optional(),
  workPackage: z.string().trim().max(120).optional(),
  milestoneId: z.string().uuid().optional(),
  assignedToId: z.string().uuid().optional(),
  priority: z.nativeEnum(ProjectTaskPriority).default(ProjectTaskPriority.MEDIUM),
  weight: z.number().positive().max(1000).default(1),
  startDate: z.string().datetime().optional(),
  dueDate: z.string().datetime().optional(),
  customerVisible: z.boolean().default(false),
  dependsOnIds: z.array(z.string().uuid()).max(20).default([])
}).superRefine((value, ctx) => {
  if (value.startDate && value.dueDate && new Date(value.dueDate) < new Date(value.startDate)) ctx.addIssue({ code: "custom", message: "Due date cannot be earlier than the start date.", path: ["dueDate"] });
  if (new Set(value.dependsOnIds).size !== value.dependsOnIds.length) ctx.addIssue({ code: "custom", message: "A task dependency can be selected only once.", path: ["dependsOnIds"] });
});
async function validateTaskAssignee(projectId: string, userId: string) {
  const assignee = await prisma.user.findFirst({ where: { id: userId, active: true, role: { not: UserRole.CUSTOMER } }, select: { id: true, name: true, role: true } });
  if (!assignee) return null;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { createdById: true } });
  if (project?.createdById === userId) return assignee;
  const membership = await prisma.projectMember.findFirst({ where: { projectId, userId, access: { in: ["UPDATE", "MANAGE"] } }, select: { id: true } });
  return membership ? assignee : null;
}

const projectManagerRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER];
app.get("/api/staff", authenticate, allow(...projectManagerRoles), asyncRoute(async (req, res) => {
  let branchUserIds: string[] | undefined;
  if (req.user!.role === UserRole.BRANCH_MANAGER) {
    const branchIds = await userBranchIds(req.user!);
    const memberships = await prisma.branchMembership.findMany({
      where: { branchId: { in: branchIds }, status: BranchMembershipStatus.ACTIVE, user: { active: true, role: { not: UserRole.CUSTOMER } } },
      select: { userId: true }
    });
    branchUserIds = [...new Set(memberships.map(item => item.userId))];
  }
  const staff = await prisma.user.findMany({
    where: { active: true, role: { not: UserRole.CUSTOMER }, ...(branchUserIds ? { id: { in: branchUserIds } } : {}) },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" }, take: 500
  });
  return res.json({ staff });
}));

app.get("/api/projects/:id/members", authenticate, asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  if (!projectMemberReadRoles.includes(req.user!.role)) return res.status(403).json({ error: { code: "STAFF_DIRECTORY_RESTRICTED", message: "Only assigned project staff can view the project assignment list." } });
  const [project, memberships] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, include: { createdBy: { select: { id: true, name: true, role: true, active: true } } } }),
    prisma.projectMember.findMany({ where: { projectId, user: { active: true, role: { not: UserRole.CUSTOMER } } }, include: { user: { select: { id: true, name: true, role: true } } } })
  ]);
  const staff = new Map<string, { id: string; name: string; role: UserRole; access: string; isCreator: boolean }>();
  if (project?.createdBy.active && project.createdBy.role !== UserRole.CUSTOMER) staff.set(project.createdBy.id, { id: project.createdBy.id, name: project.createdBy.name, role: project.createdBy.role, access: "MANAGE", isCreator: true });
  memberships.forEach(member => staff.set(member.user.id, { ...member.user, access: member.access, isCreator: member.user.id === project?.createdById }));
  return res.json({ members: [...staff.values()] });
}));

app.delete("/api/projects/:id/members/:userId", authenticate, allow(...projectManagerRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  const userId = routeParam(req, "userId");
  if (!(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { customerId: true, createdById: true } });
  if (!project || project.createdById === userId || project.customerId === userId) return res.status(400).json({ error: { code: "CORE_PROJECT_MEMBER_PROTECTED", message: "The project creator and customer cannot be removed from the project." } });
  const membership = await prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
  if (!membership) return res.status(404).json({ error: { code: "PROJECT_MEMBER_NOT_FOUND", message: "Project team member was not found." } });
  await prisma.$transaction(async tx => {
    await tx.projectMember.delete({ where: { id: membership.id } });
    await audit(tx, req.user!.id, "PROJECT_MEMBER_REMOVED", "ProjectMember", membership.id, { projectId, userId });
  });
  return res.json({ message: "Project team member removed." });
}));

app.get("/api/projects/:id/work-plan", authenticate, asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const customer = req.user!.role === UserRole.CUSTOMER || req.user!.role === UserRole.BRANCH_PARTNER;
  const [milestones, tasks] = await Promise.all([
    prisma.projectMilestone.findMany({
      where: { projectId, ...(customer ? { customerVisible: true } : {}) },
      orderBy: [{ sequence: "asc" }, { targetDate: "asc" }],
      include: { _count: { select: { tasks: customer ? { where: { customerVisible: true } } : true } } }
    }),
    prisma.projectTask.findMany({
      where: { projectId, ...(customer ? { customerVisible: true } : {}) },
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
      include: {
        assignedTo: { select: { id: true, name: true, role: true } },
        ...(customer ? {} : { blockedBy: { include: { predecessor: { select: { id: true, title: true, status: true } } } } })
      }
    })
  ]);
  const activeTasks = tasks.filter(task => task.status !== ProjectTaskStatus.CANCELLED);
  const progressPercent = calculateWeightedProgress(activeTasks.map(task => ({
    progressPercent: task.progressPercent, weight: Number(task.weight), status: task.status
  })));
  const now = new Date();
  const lookAheadEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
  const overdueTasks = activeTasks.filter(task => task.dueDate && task.dueDate < now && task.status !== ProjectTaskStatus.COMPLETED);
  const lookAheadTasks = activeTasks.filter(task =>
    task.status !== ProjectTaskStatus.COMPLETED &&
    ((task.startDate && task.startDate >= now && task.startDate <= lookAheadEnd) ||
     (task.dueDate && task.dueDate >= now && task.dueDate <= lookAheadEnd))
  ).sort((a, b) => {
    const nextDate = (task: typeof a) => [task.startDate, task.dueDate]
      .filter((value): value is Date => Boolean(value && value >= now && value <= lookAheadEnd))
      .sort((left, right) => left.getTime() - right.getTime())[0]?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return nextDate(a) - nextDate(b);
  });
  return res.json({
    milestones, tasks,
    summary: {
      progressPercent,
      progressMethod: "WEIGHTED_TASK_EFFORT",
      totalWeight: activeTasks.reduce((sum, task) => sum + Number(task.weight), 0),
      totalTasks: activeTasks.length,
      completedTasks: activeTasks.filter(task => task.status === ProjectTaskStatus.COMPLETED).length,
      blockedTasks: activeTasks.filter(task => task.status === ProjectTaskStatus.BLOCKED).length,
      overdueTasks: overdueTasks.length,
      lookAheadTasks: lookAheadTasks.slice(0, 12)
    }
  });
}));
app.post("/api/projects/:id/milestones", authenticate, allow(...planningRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = milestoneCreateSchema.parse(req.body);
  if (body.customerVisible && !(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(403).json({ error: { code: "MILESTONE_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can publish milestones to the customer portal." } });
  const milestone = await prisma.$transaction(async tx => {
    const created = await tx.projectMilestone.create({ data: {
      projectId, title: body.title, description: body.description,
      targetDate: body.targetDate ? new Date(body.targetDate) : undefined,
      forecastDate: body.forecastDate ? new Date(body.forecastDate) : undefined,
      sequence: body.sequence, customerVisible: body.customerVisible, createdById: req.user!.id
    } });
    await audit(tx, req.user!.id, "PROJECT_MILESTONE_CREATED", "ProjectMilestone", created.id, { projectId, title: body.title });
    return created;
  });
  return res.status(201).json({ milestone, message: "Project milestone created." });
}));
app.patch("/api/milestones/:id", authenticate, allow(...planningRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.projectMilestone.findUnique({ where: { id } });
  if (!current || !(await projectAccess(req.user!, current.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "MILESTONE_NOT_FOUND", message: "Milestone was not found." } });
  const body = z.object({
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().max(1200).nullable().optional(),
    status: z.nativeEnum(ProjectMilestoneStatus).optional(),
    targetDate: z.string().datetime().nullable().optional(),
    forecastDate: z.string().datetime().nullable().optional(),
    sequence: z.number().int().min(0).max(10000).optional(),
    customerVisible: z.boolean().optional()
  }).parse(req.body);
  if (body.customerVisible !== undefined && !(await projectAccess(req.user!, current.projectId, "MANAGE"))) return res.status(403).json({ error: { code: "MILESTONE_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can change customer visibility." } });
  if (body.status && body.status !== current.status) {
    try { validateMilestoneTransition(current.status, body.status, req.user!.id, true); }
    catch { return res.status(409).json({ error: { code: "INVALID_MILESTONE_TRANSITION", message: "This milestone cannot move from " + current.status + " to " + body.status + "." } }); }
  }
  if (body.status === ProjectMilestoneStatus.COMPLETED) {
    const unfinished = await prisma.projectTask.count({ where: { milestoneId: id, status: { notIn: [ProjectTaskStatus.COMPLETED, ProjectTaskStatus.CANCELLED] } } });
    if (unfinished > 0) return res.status(409).json({ error: { code: "MILESTONE_TASKS_INCOMPLETE", message: "Complete or cancel all milestone tasks before completing this milestone." } });
  }
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.projectMilestone.update({ where: { id }, data: {
      ...body,
      targetDate: body.targetDate === undefined ? undefined : body.targetDate === null ? null : new Date(body.targetDate),
      forecastDate: body.forecastDate === undefined ? undefined : body.forecastDate === null ? null : new Date(body.forecastDate),
      completedAt: body.status === ProjectMilestoneStatus.COMPLETED ? new Date() : body.status ? null : undefined
    } });
    await audit(tx, req.user!.id, "PROJECT_MILESTONE_UPDATED", "ProjectMilestone", id, { projectId: current.projectId, changes: Object.keys(body) });
    return saved;
  });
  return res.json({ milestone: updated, message: "Milestone updated." });
}));
app.post("/api/projects/:id/tasks", authenticate, allow(...planningRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = taskCreateSchema.parse(req.body);
  if (body.customerVisible && !(await projectAccess(req.user!, projectId, "MANAGE"))) return res.status(403).json({ error: { code: "TASK_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can publish tasks to the customer portal." } });
  if (body.milestoneId) {
    const milestone = await prisma.projectMilestone.findFirst({ where: { id: body.milestoneId, projectId }, select: { id: true } });
    if (!milestone) return res.status(400).json({ error: { code: "MILESTONE_PROJECT_MISMATCH", message: "Select a milestone from this project." } });
  }
  if (body.assignedToId && !(await validateTaskAssignee(projectId, body.assignedToId))) return res.status(400).json({ error: { code: "INVALID_TASK_ASSIGNEE", message: "Assignee must be an active staff member assigned to this project." } });
  if (body.dependsOnIds.length) {
    const predecessors = await prisma.projectTask.findMany({ where: { id: { in: body.dependsOnIds }, projectId }, select: { id: true } });
    if (predecessors.length !== body.dependsOnIds.length) return res.status(400).json({ error: { code: "INVALID_TASK_DEPENDENCY", message: "All dependencies must be different tasks from the same project." } });
  }
  const task = await prisma.$transaction(async tx => {
    const created = await tx.projectTask.create({ data: {
      projectId, milestoneId: body.milestoneId, title: body.title, description: body.description,
      workPackage: body.workPackage, assignedToId: body.assignedToId, priority: body.priority,
      weight: money(body.weight),
      startDate: body.startDate ? new Date(body.startDate) : undefined,
      dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
      customerVisible: body.customerVisible, createdById: req.user!.id,
      ...(body.dependsOnIds.length ? { blockedBy: { create: body.dependsOnIds.map(predecessorId => ({ predecessorId })) } } : {})
    } });
    await audit(tx, req.user!.id, "PROJECT_TASK_CREATED", "ProjectTask", created.id, { projectId, milestoneId: body.milestoneId, assignedToId: body.assignedToId, dependsOn: body.dependsOnIds });
    if (body.assignedToId && body.assignedToId !== req.user!.id) await notify(tx, {
      recipientId: body.assignedToId, actorId: req.user!.id, projectId, type: NotificationType.TASK_ASSIGNED,
      title: "New project task assigned", message: "You have been assigned: " + created.title,
      entityType: "ProjectTask", entityId: created.id
    });
    return created;
  });
  return res.status(201).json({ task, message: "Project task created and assigned." });
}));
app.patch("/api/tasks/:id", authenticate, allow(...planningRoles), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.projectTask.findUnique({ where: { id }, include: { blockedBy: { include: { predecessor: { select: { id: true, title: true, status: true } } } } } });
  if (!current || !(await projectAccess(req.user!, current.projectId, "UPDATE"))) return res.status(404).json({ error: { code: "TASK_NOT_FOUND", message: "Project task was not found." } });
  const body = z.object({
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: z.nativeEnum(ProjectTaskStatus).optional(),
    priority: z.nativeEnum(ProjectTaskPriority).optional(),
    progressPercent: z.number().int().min(0).max(100).optional(),
    weight: z.number().positive().max(1000).optional(),
    assignedToId: z.string().uuid().nullable().optional(),
    startDate: z.string().datetime().nullable().optional(),
    dueDate: z.string().datetime().nullable().optional(),
    blockedReason: z.string().trim().min(3).max(500).nullable().optional(),
    customerVisible: z.boolean().optional()
  }).parse(req.body);
  if (body.customerVisible !== undefined && !(await projectAccess(req.user!, current.projectId, "MANAGE"))) return res.status(403).json({ error: { code: "TASK_VISIBILITY_REQUIRES_MANAGER", message: "Only a project manager can change customer visibility." } });
  if (body.assignedToId && !(await validateTaskAssignee(current.projectId, body.assignedToId))) return res.status(400).json({ error: { code: "INVALID_TASK_ASSIGNEE", message: "Assignee must be an active staff member assigned to this project." } });
  const nextStatus = body.status || current.status;
  if (body.status && body.status !== current.status) {
    try { validateTaskTransition(current.status, body.status, req.user!.id, true); }
    catch { return res.status(409).json({ error: { code: "INVALID_TASK_TRANSITION", message: "This task cannot move from " + current.status + " to " + body.status + "." } }); }
  }
  if (nextStatus === ProjectTaskStatus.IN_PROGRESS || nextStatus === ProjectTaskStatus.IN_REVIEW || nextStatus === ProjectTaskStatus.COMPLETED) {
    const incomplete = current.blockedBy.filter(link => link.predecessor.status !== ProjectTaskStatus.COMPLETED && link.predecessor.status !== ProjectTaskStatus.CANCELLED);
    if (incomplete.length) return res.status(409).json({ error: { code: "TASK_DEPENDENCIES_INCOMPLETE", message: "Complete prerequisite tasks before starting, reviewing or completing this task.", blockers: incomplete.map(link => ({ id: link.predecessor.id, title: link.predecessor.title })) } });
  }
  if (nextStatus === ProjectTaskStatus.BLOCKED && !(body.blockedReason || current.blockedReason)) return res.status(400).json({ error: { code: "BLOCK_REASON_REQUIRED", message: "Provide a reason when marking a task as blocked." } });
  const progressPercent = nextStatus === ProjectTaskStatus.COMPLETED ? 100 : nextStatus === ProjectTaskStatus.TODO ? 0 : body.progressPercent ?? current.progressPercent;
  const updated = await prisma.$transaction(async tx => {
    const saved = await tx.projectTask.update({ where: { id }, data: {
      title: body.title, description: body.description, status: body.status, priority: body.priority,
      progressPercent, weight: body.weight === undefined ? undefined : money(body.weight), assignedToId: body.assignedToId,
      startDate: body.startDate === undefined ? undefined : body.startDate === null ? null : new Date(body.startDate),
      dueDate: body.dueDate === undefined ? undefined : body.dueDate === null ? null : new Date(body.dueDate),
      blockedReason: nextStatus === ProjectTaskStatus.BLOCKED ? body.blockedReason ?? current.blockedReason : body.blockedReason ?? (body.status ? null : undefined),
      customerVisible: body.customerVisible,
      completedAt: nextStatus === ProjectTaskStatus.COMPLETED ? new Date() : body.status ? null : undefined
    } });
    await audit(tx, req.user!.id, "PROJECT_TASK_UPDATED", "ProjectTask", id, { projectId: current.projectId, changes: Object.keys(body), status: nextStatus, progressPercent });
    if (body.status && body.status !== current.status) {
      const recipients = new Set([current.createdById, current.assignedToId].filter((value): value is string => Boolean(value) && value !== req.user!.id));
      for (const recipientId of recipients) await notify(tx, {
        recipientId, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.TASK_UPDATED,
        title: "Project task updated", message: saved.title + " is now " + nextStatus.toLowerCase().replace(/_/g, " ") + ".",
        entityType: "ProjectTask", entityId: saved.id
      });
    }
    if (body.assignedToId && body.assignedToId !== current.assignedToId && body.assignedToId !== req.user!.id) await notify(tx, {
      recipientId: body.assignedToId, actorId: req.user!.id, projectId: current.projectId, type: NotificationType.TASK_ASSIGNED,
      title: "Project task assigned to you", message: "You have been assigned: " + saved.title,
      entityType: "ProjectTask", entityId: saved.id
    });
    return saved;
  });
  return res.json({ task: updated, message: "Project task updated." });
}));



const scopeChangeRoles: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.CORPORATE_OPS, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.SITE_ENGINEER];
const scopeChangeCreateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(5).max(3000),
  reason: z.string().trim().min(3).max(1200),
  estimatedCostImpact: z.number().finite().min(-100000000).max(100000000).optional(),
  estimatedDaysImpact: z.number().int().min(-3650).max(3650).optional()
});

app.get("/api/projects/:id/scope-changes", authenticate, asyncRoute(async (req, res) => {
  if (req.user!.role === UserRole.BRANCH_PARTNER) return res.status(403).json({ error: { code: "PARTNER_FINANCIAL_ACCESS_RESTRICTED", message: "Branch partners do not have access to customer-sensitive financial or operational records." } });
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "VIEW"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const isCustomer = req.user!.role === UserRole.CUSTOMER;
  const requests = await prisma.scopeChangeRequest.findMany({
    where: { projectId }, orderBy: { createdAt: "desc" },
    include: { createdBy: { select: { id: true, name: true } }, reviewedBy: { select: { id: true, name: true } } }
  });
  return res.json({ scopeChanges: requests.map(item => isCustomer ? {
    id: item.id, title: item.title, description: item.description, reason: item.reason,
    estimatedCostImpact: item.estimatedCostImpact, estimatedDaysImpact: item.estimatedDaysImpact,
    status: item.status, customerDecision: item.customerDecision, customerDecisionAt: item.customerDecisionAt,
    createdAt: item.createdAt, createdBy: item.createdBy
  } : item) });
}));

app.post("/api/projects/:id/scope-changes", authenticate, allow(...scopeChangeRoles), asyncRoute(async (req, res) => {
  const projectId = routeParam(req, "id");
  if (!(await projectAccess(req.user!, projectId, "UPDATE"))) return res.status(404).json({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found." } });
  const body = scopeChangeCreateSchema.parse(req.body);
  const created = await prisma.$transaction(async tx => {
    const item = await tx.scopeChangeRequest.create({ data: {
      projectId, title: body.title, description: body.description, reason: body.reason,
      estimatedCostImpact: body.estimatedCostImpact === undefined ? undefined : money(body.estimatedCostImpact),
      estimatedDaysImpact: body.estimatedDaysImpact, createdById: req.user!.id
    } });
    await audit(tx, req.user!.id, "SCOPE_CHANGE_SUBMITTED", "ScopeChangeRequest", item.id, { projectId, title: item.title });
    return item;
  });
  return res.status(201).json({ scopeChange: created, message: "Scope change submitted for review. Do not begin changed work until customer consent and internal approvals are complete." });
}));

app.patch("/api/scope-changes/:id/review", authenticate, allow(...scopeChangeRoles.filter(role => role !== UserRole.SITE_ENGINEER)), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.scopeChangeRequest.findUnique({ where: { id } });
  if (!current || !(await projectAccess(req.user!, current.projectId, "MANAGE"))) return res.status(404).json({ error: { code: "SCOPE_CHANGE_NOT_FOUND", message: "Scope change was not found." } });
  const body = z.object({ status: z.enum(["APPROVED", "REJECTED"]), reviewNotes: z.string().trim().max(1200).optional() }).parse(req.body);
  try { validateScopeChangeReview(current.status, current.customerDecision, body.status); }
  catch (error) { return res.status(409).json({ error: { code: "SCOPE_CHANGE_REVIEW_NOT_ALLOWED", message: error instanceof Error ? error.message : "Scope change cannot be reviewed." } }); }
  const saved = await prisma.$transaction(async tx => {
    const claim = await tx.scopeChangeRequest.updateMany({
      where: { id, status: ScopeChangeStatus.SUBMITTED, customerDecision: current.customerDecision },
      data: { status: body.status, reviewNotes: body.reviewNotes, reviewedById: req.user!.id, reviewedAt: new Date() }
    });
    if (claim.count !== 1) return null;
    const updated = await tx.scopeChangeRequest.findUniqueOrThrow({ where: { id } });
    await audit(tx, req.user!.id, "SCOPE_CHANGE_REVIEWED", "ScopeChangeRequest", id, { projectId: current.projectId, status: body.status });
    return updated;
  });
  if (!saved) return res.status(409).json({ error: { code: "SCOPE_CHANGE_ALREADY_REVIEWED", message: "This scope change was updated by another user. Refresh and review the latest status." } });
  return res.json({ scopeChange: saved, message: body.status === "APPROVED" ? "Scope change internally approved. Update the project plan and estimate before execution." : "Scope change rejected." });
}));

app.patch("/api/scope-changes/:id/customer-decision", authenticate, requireRole(UserRole.CUSTOMER), asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const current = await prisma.scopeChangeRequest.findUnique({ where: { id }, include: { project: { select: { customerId: true } } } });
  if (!current || current.project.customerId !== req.user!.id) return res.status(404).json({ error: { code: "SCOPE_CHANGE_NOT_FOUND", message: "Scope change was not found." } });
  const body = z.object({ decision: z.enum(["ACCEPTED", "DECLINED"]) }).parse(req.body);
  try { validateCustomerScopeDecision(current.status, current.customerDecision, body.decision); }
  catch (error) { return res.status(409).json({ error: { code: "SCOPE_CHANGE_DECISION_CLOSED", message: error instanceof Error ? error.message : "Customer decision is closed." } }); }
  const saved = await prisma.$transaction(async tx => {
    const claim = await tx.scopeChangeRequest.updateMany({
      where: { id, status: ScopeChangeStatus.SUBMITTED, customerDecision: ScopeChangeCustomerDecision.PENDING },
      data: { customerDecision: body.decision, customerDecisionAt: new Date() }
    });
    if (claim.count !== 1) return null;
    const updated = await tx.scopeChangeRequest.findUniqueOrThrow({ where: { id } });
    await audit(tx, req.user!.id, "SCOPE_CHANGE_CUSTOMER_DECISION", "ScopeChangeRequest", id, { projectId: current.projectId, decision: body.decision });
    return updated;
  });
  if (!saved) return res.status(409).json({ error: { code: "SCOPE_CHANGE_DECISION_CLOSED", message: "This scope change was updated by another user. Refresh to see the latest decision." } });
  return res.json({ scopeChange: saved, message: body.decision === "ACCEPTED" ? "Customer acceptance recorded. Internal approval is still required before the change is authorised." : "Customer declined the proposed scope change." });
}));

app.use((req, res) => res.status(404).json({ error: { code: "ROUTE_NOT_FOUND", message: "The requested service endpoint was not found." } }));
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Please check the submitted information.", details: err.issues.map(i => ({ field: i.path.join("."), message: i.message })) }, correlationId: res.locals.correlationId });
  const e = err as { status?: number; code?: string; message?: string };
  if (e.status) return res.status(e.status).json({ error: { code: e.code || "REQUEST_FAILED", message: e.message || "The request could not be completed." }, correlationId: res.locals.correlationId });
  if (e.code === "P2002") return res.status(409).json({ error: { code: "DUPLICATE_REQUEST", message: "This request has already been recorded." }, correlationId: res.locals.correlationId });
  console.error("Unhandled API error", err);
  return res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again or contact support." }, correlationId: res.locals.correlationId });
});

export { app };

if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => console.log(`Sanora API listening on :${port}`));
}
process.on("SIGINT", async () => { await prisma.$disconnect(); process.exit(0); });
process.on("SIGTERM", async () => { await prisma.$disconnect(); process.exit(0); });

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Query,
  Post,
  Put,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiExtraModels, ApiForbiddenResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags, ApiUnauthorizedResponse, getSchemaPath } from '@nestjs/swagger';
import { AdminAccessGuard, type AdminRequest } from '../auth/admin-access.guard.js';
import { ApprovalBody, LicenceRejectBody, LicenceVerifyBody, NegativeWalletLimitBody, WalletTopUpBody } from '../openapi/schemas.js';
import { LicenceReviewService, readLicenceReview } from './licence-review.service.js';
import { MotorcycleReviewService } from './motorcycle-review.service.js';
import { readApprovalDecision, RiderApprovalService } from './rider-approval.service.js';
import { WalletService } from './wallet.service.js';
import { RiderListService } from './rider-list.service.js';

@ApiTags('Admin riders')
@ApiBearerAuth('bearer')
@ApiExtraModels(LicenceVerifyBody, LicenceRejectBody)
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Admin access is required' })
@Controller('admin/riders')
@UseGuards(AdminAccessGuard)
export class RiderAdminController {
  constructor(
    private readonly licences: LicenceReviewService,
    private readonly approvals: RiderApprovalService,
    private readonly wallets: WalletService,
    private readonly riderList: RiderListService,
    private readonly motorcycles: MotorcycleReviewService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List riders' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiQuery({ name: 'approvalStatus', required: false, schema: { type: 'string', enum: ['PENDING', 'APPROVED', 'SUSPENDED', 'REJECTED'] } })
  @ApiQuery({ name: 'verificationStatus', required: false, schema: { type: 'string', enum: ['PENDING', 'VERIFIED', 'REJECTED'] } })
  @ApiQuery({ name: 'phone', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'name', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'A page of rider profiles.' })
  listRiders(@Query() query: Record<string, unknown>) {
    return this.riderList.list(query);
  }
  @Get(':riderProfileId')
  @ApiOperation({ summary: 'Read one rider profile' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiOkResponse({ description: 'The rider profile and verification state.' })
  getRiderDetails(@Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string) {
    return this.riderList.getById(riderProfileId);
  }

  @Get(':riderProfileId/licence-reviews')
  @ApiOperation({ summary: 'List licence verification decisions for a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiOkResponse({ description: 'Paginated licence review history. Each row includes reviewerId and the administrator full name. Image bytes are not included.' })
  licenceReviews(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Query() query: Record<string, unknown>,
  ) {
    requiredAdmin(request);
    return this.licences.listForRider(riderProfileId, query);
  }

  @Get(':riderProfileId/motorcycle-reviews')
  @ApiOperation({ summary: 'List motorcycle verification decisions for a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiOkResponse({ description: 'Paginated motorcycle review history. Each row includes reviewerId and the administrator full name.' })
  motorcycleReviews(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Query() query: Record<string, unknown>,
  ) {
    requiredAdmin(request);
    return this.motorcycles.listForRider(riderProfileId, query);
  }

  @Get(':riderProfileId/approval-audits')
  @ApiOperation({ summary: 'List approval and suspension decisions for a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiOkResponse({ description: 'Paginated approval audit history. Each row includes actorId and the administrator full name.' })
  approvalAudits(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Query() query: Record<string, unknown>,
  ) {
    requiredAdmin(request);
    return this.approvals.listAudits(riderProfileId, query);
  }

  @Get(':riderProfileId/activity')
  @ApiOperation({ summary: 'List delivery assignments for a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiOkResponse({ description: 'Paginated assignment and delivery history. Read only.' })
  riderActivity(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Query() query: Record<string, unknown>,
  ) {
    requiredAdmin(request);
    return this.riderList.activity(riderProfileId, query);
  }
  @Post(':riderProfileId/licence-verification')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify or reject a rider licence image' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiBody({
    schema: { oneOf: [{ $ref: getSchemaPath(LicenceVerifyBody) }, { $ref: getSchemaPath(LicenceRejectBody) }] },
  })
  @ApiOkResponse({ description: 'The licence review result.' })
  verifyLicence(@Req() request: AdminRequest, @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string, @Body() body: unknown) {
    const admin = requiredAdmin(request);
    return this.licences.review(admin, riderProfileId, readLicenceReview(body));
  }

  @Get(':riderProfileId/licence-image')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Download the rider licence image' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiOkResponse({ description: 'The private licence image.', content: { 'image/*': { schema: { type: 'string', format: 'binary' } } } })
  async licenceImage(@Req() request: AdminRequest, @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string) {
    requiredAdmin(request);
    const image = await this.licences.currentImage(riderProfileId);
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      disposition: 'inline',
    });
  }

  @Post(':riderProfileId/approval')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend or reactivate a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiBody({ type: ApprovalBody })
  @ApiOkResponse({ description: 'The rider approval state after the decision.' })
  approval(@Req() request: AdminRequest, @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string, @Body() body: unknown) {
    const admin = requiredAdmin(request);
    return this.approvals.decide(admin, riderProfileId, readApprovalDecision(body));
  }

  @Get(':riderProfileId/wallet')
  @ApiOperation({ summary: 'Read the effective negative wallet limit' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiOkResponse({ description: 'Balance, effective limit, limit source, reserved fees, and available capacity. This does not change the wallet.' })
  wallet(@Req() request: AdminRequest, @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string) {
    requiredAdmin(request);
    return this.wallets.summary(riderProfileId);
  }

  @Get(':riderProfileId/wallet/payment-exceptions')
  @ApiOperation({ summary: 'List wallet payment exceptions for a rider' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiOkResponse({ description: 'Recorded payment exceptions. Reading them does not change a balance.' })
  paymentExceptions(@Req() request: AdminRequest, @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string) {
    requiredAdmin(request);
    return this.wallets.paymentExceptions(riderProfileId);
  }

  @Get(':riderProfileId/wallet/transactions')
  walletTransactions(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Query() query: unknown,
  ) {
    requiredAdmin(request);
    return this.wallets.adminTransactions(riderProfileId, query);
  }

  @Put(':riderProfileId/wallet/negative-limit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set or clear a rider negative wallet limit' })
  @ApiParam({ name: 'riderProfileId', format: 'uuid' })
  @ApiBody({ type: NegativeWalletLimitBody })
  @ApiOkResponse({ description: 'The effective limit after the change. The balance and open reservations stay as they were. Null uses the global default.' })
  setNegativeWalletLimit(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Body() body: unknown,
  ) {
    const admin = requiredAdmin(request);
    return this.wallets.setBorrowingLimit(admin, riderProfileId, body);
  }

  @Post(':riderProfileId/wallet/top-ups')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record a manual wallet top-up' })
  @ApiParam({ name: 'riderProfileId' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Stable key for this top-up. Reuse it if the response is lost.' })
  @ApiBody({ type: WalletTopUpBody })
  @ApiOkResponse({ description: 'The recorded top-up. Repeating the same key does not credit the wallet twice.' })
  topUp(
    @Req() request: AdminRequest,
    @Param('riderProfileId', new ParseUUIDPipe({ version: '7' })) riderProfileId: string,
    @Body() body: unknown,
  ) {
    const admin = requiredAdmin(request);
    return this.wallets.topUp(admin, riderProfileId, body, readIdempotencyKey(request));
  }
}

function requiredAdmin(request: AdminRequest) {
  if (!request.admin) {
    throw new ForbiddenException('Admin access is required');
  }
  return request.admin;
}

function readIdempotencyKey(request: AdminRequest): string {
  const header = request.headers?.['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException('Enter an idempotency key');
  }
  return value.trim();
}



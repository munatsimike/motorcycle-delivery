import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { readEcocashAttempts, type EcocashAttemptPage } from './ecocash-attempt-history.js';

@Injectable()
export class EcocashAttemptHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  list(riderProfileId: string, query: unknown): Promise<EcocashAttemptPage> {
    return readEcocashAttempts(this.prisma, riderProfileId, query);
  }
}

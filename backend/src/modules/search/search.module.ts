import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators';
import { DomainException } from '../../common/exceptions';
import { EstatesModule } from '../estates/estates.module';
import { EstatesService } from '../estates/estates.service';
import { WillsModule } from '../wills/wills.module';
import { WillsService } from '../wills/wills.service';
import { DocumentsModule } from '../documents/documents.module';
import { DocumentsService } from '../documents/documents.service';
import { AssetsModule } from '../assets/assets.module';
import { AssetsService } from '../assets/assets.service';
import { WorkflowsService } from '../workflows/workflows.service';

export interface SearchHit {
  type: 'ESTATE' | 'WILL' | 'VERSION' | 'DOCUMENT' | 'ASSET' | 'PARTICIPANT' | 'TASK';
  id: string;
  estateId: string;
  estateName: string;
  title: string;
  subtitle: string | null;
}

/**
 * Search across what the caller may already see. Every source is the same
 * service method the regular list endpoints use, so search can never return
 * a resource those endpoints would hide.
 * ponytail: in-memory match over each source's first 100 rows per estate;
 * move to PostgreSQL full-text (tsvector + GIN) if estates grow past that.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly estates: EstatesService,
    private readonly wills: WillsService,
    private readonly documents: DocumentsService,
    private readonly assets: AssetsService,
    private readonly workflows: WorkflowsService,
  ) {}

  async search(userId: string, q: string, limit = 30): Promise<{ query: string; items: SearchHit[] }> {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) throw new DomainException('VALIDATION_FAILED', 'Search needs at least 2 characters');
    const has = (...fields: (string | null | undefined)[]) => fields.some((f) => f?.toLowerCase().includes(needle));
    const denied = () => null; // a role without access to a source simply contributes nothing

    const estates = await this.estates.listUserEstates(userId);
    const perEstate = await Promise.all(
      estates.map(async (e) => {
        const hit = (h: Omit<SearchHit, 'estateId' | 'estateName'>): SearchHit => ({ ...h, estateId: e.id, estateName: e.name });
        const [will, docs, assets, people] = await Promise.all([
          this.wills.getEstateWill(userId, e.id).catch(denied),
          this.documents.list(userId, e.id, { limit: 100 }).catch(denied),
          this.assets.list(userId, e.id, { limit: 100 }).catch(denied),
          this.estates.listParticipants(userId, e.id).catch(denied),
        ]);
        return [
          ...(has(e.name, e.description) ? [hit({ type: 'ESTATE', id: e.id, title: e.name, subtitle: e.status })] : []),
          ...(will?.will && has(will.will.title) ? [hit({ type: 'WILL', id: will.will.id, title: will.will.title, subtitle: will.will.status })] : []),
          ...(will?.versions ?? []).filter((v) => has(`version ${v.versionNo}`, `v${v.versionNo}`, v.changeSummary, v.sha256)).map((v) => hit({ type: 'VERSION', id: v.id, title: `Version ${v.versionNo}`, subtitle: v.changeSummary ?? v.status })),
          ...(docs?.items ?? []).filter((d) => has(d.fileName, d.category, d.sha256)).map((d) => hit({ type: 'DOCUMENT', id: d.id, title: d.fileName, subtitle: d.category })),
          ...(assets?.items ?? []).filter((a) => has(a.label, a.category)).map((a) => hit({ type: 'ASSET', id: a.id, title: a.label, subtitle: a.category })),
          ...(people?.participants ?? []).filter((p) => has(p.fullName, p.email)).map((p) => hit({ type: 'PARTICIPANT', id: p.membershipId, title: p.fullName ?? p.email, subtitle: p.role })),
        ];
      }),
    );
    const tasks = await this.workflows.myTasks(userId, { limit: 100 });
    const taskHits: SearchHit[] = tasks.items
      .filter((t) => has(t.title, t.type))
      .map((t) => ({ type: 'TASK', id: t.id, estateId: t.workflowInstance.estateId, estateName: t.workflowInstance.estate.name, title: t.title, subtitle: t.status }));

    return { query: q, items: [...perEstate.flat(), ...taskHits].slice(0, Math.min(Math.max(limit, 1), 100)) };
  }
}

@ApiTags('Search')
@ApiBearerAuth()
@Controller('api/v1')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get('search')
  @ApiQuery({ name: 'q', required: true })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOperation({ summary: 'Search estates, wills, versions, documents, assets, participants and tasks the caller is authorised to see' })
  find(@CurrentUser('id') userId: string, @Query('q') q = '', @Query('limit') limit?: string) {
    return this.search.search(userId, q, limit ? Number(limit) || 30 : 30);
  }
}

@Module({
  imports: [EstatesModule, WillsModule, DocumentsModule, AssetsModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}

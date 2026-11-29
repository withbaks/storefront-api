import { Controller, Get, Headers, Param, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/roles.decorator';
import { CollectionsService } from './collections.service';
import {
  ListCollectionProductsQueryDto,
  ListCollectionsQueryDto,
} from './dto/list-collections.dto';

@ApiTags('collections')
@Controller('collections')
export class CollectionsController {
  constructor(private readonly collectionsService: CollectionsService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List active collections' })
  list(@Query() query: ListCollectionsQueryDto) {
    return this.collectionsService.listPublic(query);
  }

  @Public()
  @Get(':slug/products')
  @ApiOperation({ summary: 'List products in a collection (resolved membership)' })
  @ApiHeader({ name: 'Accept-Currency', required: false })
  products(
    @Param('slug') slug: string,
    @Query() query: ListCollectionProductsQueryDto,
    @Headers('accept-currency') acceptCurrency?: string,
  ) {
    return this.collectionsService.listProductsBySlug(slug, query, acceptCurrency);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Get collection by slug' })
  bySlug(@Param('slug') slug: string) {
    return this.collectionsService.findBySlug(slug);
  }
}

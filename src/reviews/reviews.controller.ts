import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/roles.decorator';
import { CursorPaginationQueryDto } from '../common/dto/pagination.dto';
import { CreateReviewDto, UpdateReviewDto } from './dto/create-review.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Public()
  @Get('products/:slug/reviews')
  listPublic(@Param('slug') slug: string, @Query() query: CursorPaginationQueryDto) {
    return this.reviewsService.listApprovedForProductSlug(slug, query);
  }

  @Post('products/:slug/reviews')
  create(@CurrentUser() user: AuthUser, @Param('slug') slug: string, @Body() dto: CreateReviewDto) {
    return this.reviewsService.createForProductSlug(user.id, slug, dto);
  }

  @Patch('reviews/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateReviewDto) {
    return this.reviewsService.updateMine(user.id, id, dto);
  }

  @Delete('reviews/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.reviewsService.deleteMine(user.id, id);
  }
}

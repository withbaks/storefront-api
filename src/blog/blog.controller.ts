import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/roles.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { BlogService } from './blog.service';
import { ListBlogPostsQueryDto } from './dto/create-blog-post.dto';

@ApiTags('blog')
@Controller('blog')
export class BlogController {
  constructor(private readonly blogService: BlogService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List published blog posts' })
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  list(@Query() query: ListBlogPostsQueryDto) {
    return this.blogService.listPublic(query);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Get published blog post by slug' })
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  bySlug(@Param('slug') slug: string) {
    return this.blogService.findBySlug(slug);
  }
}

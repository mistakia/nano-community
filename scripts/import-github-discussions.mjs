import debug from 'debug'
import dayjs from 'dayjs'
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import { graphql } from '@octokit/graphql'

import { isMain } from '#common'
import db from '#db'
import report_job from '#libs-server/report-job.mjs'
import mint_github_installation_token from '#libs-server/mint-github-installation-token.mjs'

const argv = yargs(hideBin(process.argv)).argv
const log = debug('import-github-discussions')

const getDiscussions = async ({ repo, query, token }) => {
  const paths = repo.split('/')
  const name = paths[1]
  const owner = paths[0]

  const { repository } = await graphql(
    `
{
  repository(name: "${name}", owner: "${owner}") {
    discussions(
      ${query}
      orderBy: { field: UPDATED_AT, direction: DESC }
    ) {
      nodes {
        body
        id
        title
        url
        stateReason
        closed
        closedAt
        category {
          id
          name
        }
        author {
          login
          avatarUrl
          ... on User {
            id
            name
          }
        }
        number
        publishedAt
        updatedAt
        upvoteCount
        labels(last: 100) {
          nodes {
            id
            name
            color
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
}
    `,
    {
      headers: {
        authorization: `token ${token}`
      }
    }
  )

  return {
    discussions: repository.discussions.nodes,
    ...repository.discussions.pageInfo
  }
}

const formatDiscussion = ({ item, repo }) => ({
  id: item.id,
  author_id: item.author.id || item.author.login || 'unknown',
  author_name: item.author.name || item.author.login || 'unknown',
  author_avatar: item.author.avatarUrl || '',
  ref: item.number,
  title: item.title,
  url: item.url,
  repo,
  body: item.body,
  upvotes: item.upvoteCount,
  category_id: item.category.id,
  category_name: item.category.name,
  created_at: dayjs(item.publishedAt).toDate(),
  updated_at: item.updatedAt ? dayjs(item.updatedAt).toDate() : null,
  closed: item.closed,
  closed_at: item.closedAt ? dayjs(item.closedAt).toDate() : null,
  state_reason: item.stateReason
})

const formatLabels = ({ id, item }) => ({
  discussion_id: id,
  label_id: item.id,
  label_name: item.name,
  label_color: item.color
})

const saveDiscussions = async ({ items, repo }) => {
  const discussions = []
  const discussion_labels = []
  for (const item of items) {
    const discussion = formatDiscussion({ item, repo })
    discussions.push(discussion)
    for (const label_item of item.labels.nodes) {
      const labels = formatLabels({ id: discussion.id, item: label_item })
      discussion_labels.push(labels)
    }
  }

  if (discussions.length) {
    log(`saving ${discussions.length} discussions`)
    await db('github_discussions').insert(discussions).onConflict('id').merge()
  }

  if (discussion_labels.length) {
    log(`saving ${discussion_labels.length} labels`)

    // delete any potentially stale labels
    const discussionIds = discussion_labels.map((i) => i.discussion_id)
    await db('github_discussion_labels')
      .del()
      .whereIn('discussion_id', discussionIds)

    await db('github_discussion_labels')
      .insert(discussion_labels)
      .onConflict(['discussion_id', 'label_id'])
      .merge()
  }
}

const importGithubDiscussions = async ({ repo, all = false }) => {
  if (!repo) {
    log('missing repo')
    return
  }

  log(`importing discussions from ${repo}`)

  let lastUpdated
  if (all) {
    log('importing all discussions')
  } else {
    const rows = await db('github_discussions')
      .where({ repo })
      .orderBy('updated_at', 'desc')
      .limit(1)
    lastUpdated = rows.length ? dayjs(rows[0].updated_at).unix() : undefined
    log(`importing discussions updated since: ${lastUpdated}`)
  }

  const { token } = await mint_github_installation_token()

  let result = {}
  do {
    const query = result.endCursor
      ? `after: "${result.endCursor}"`
      : 'last: 100'
    result = await getDiscussions({ repo, query, token })

    const { discussions } = result
    await saveDiscussions({ items: discussions, repo })

    const lastDiscussion = discussions[discussions.length - 1]
    const lastDiscussionUpdatedAt = dayjs(lastDiscussion.updatedAt).unix()
    log(`last retreived discussion updated at: ${lastDiscussionUpdatedAt}`)
    if (lastDiscussionUpdatedAt < lastUpdated) {
      log(
        `retrieved all updated discussions since last updated: ${lastUpdated}`
      )
      break
    }
  } while (result.hasNextPage)
}

if (isMain(import.meta.url)) {
  debug.enable('import-github-discussions')
  const main = async () => {
    const start_time = Date.now()
    let error
    try {
      if (!argv.repo) {
        throw new Error('missing --repo')
      }

      await importGithubDiscussions({ repo: argv.repo })
    } catch (err) {
      error = err
      console.log(err)
    }

    await report_job({
      job_id: 'nano-community-import-github-discussions',
      success: !error,
      reason: error ? error.message : null,
      duration_ms: Date.now() - start_time
    })

    process.exit()
  }

  try {
    main()
  } catch (err) {
    console.log(err)
    process.exit()
  }
}

export default importGithubDiscussions

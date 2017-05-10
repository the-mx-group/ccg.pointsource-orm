var JSONPath = require('jsonpath-plus');

function _evaluate(value, expression){
    if (expression.$and){
        _.forEach(expression.$and, function(condition) {
            result = _evaluate(value, condition);
            return result;
        })
    }else if (expression.$or){
        _.forEach(expression.$or, function(condition){
            result = _evaluate(value, condition);
            // We don't need to continue further if the result is truthy
            if (result)
            {
                return false;
            }
        });
    }else if (_.has(expression, '$eq')){
        result = _.eq(value,expression.$eq);
    }else if (_.has(expression, '$ne')){
        result = value !== expression.$ne;
    }else if (_.has(expression, '$gt')){
        result = _.gt(value,expression.$gt);
    }else if (_.has(expression, '$gte')){
        result = _.gte(value,expression.$gte);
    }else if (_.has(expression, '$lt')){
        result = _.lt(value,expression.$lt);
    }else if (_.has(expression, '$lte')){
        result = _.lte(value,expression.$lte);
    } else {
        throw 'Condition type: ' + expression + ' is unknown';
    }
    return result;
}

function evaluate(document, fieldPath, expression){
    var result = JSONPath({json: document, path: fieldPath});
    var value = result && result.length === 1 ? result[0] : null;
    return _evaluate(value, expression);
}

module.exports = {
    evaluate : evaluate
}